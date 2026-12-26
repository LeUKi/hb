import { expect, type Page, test } from "@playwright/test";
import {
  type ActivityProofData,
  type AdminCursorList,
  type AdminUserDetail,
  type AdminUserListItem,
  type CreateActivityInput,
  emptyActivityInput,
  encodeActivityEmoji,
  formatAmount,
  type ManagedActivity,
  type ProofRaise,
} from "../packages/contracts/src";
import raisedVectors from "../packages/contracts/test/fixtures/draw-proof-raise.json";
import v3Vectors from "../packages/contracts/test/fixtures/draw-proof-v3.json";
import {
  type MockUser,
  mockSession,
  openApp,
  shown,
  viewer,
} from "./support/app";

// 加注 (docs/raise-design.md) away from the 红包 page: 发多少's 允许加注
// (§3.8), its switch in 网站管理, and the 开奖证明 of a raised 红包 (§6),
// on the shared test vectors so the checks really run.

type Input = CreateActivityInput["activity"];
const id = "dddddddd-1111-4222-8333-444444444444";

const managed = (
  config: Input,
  status: ManagedActivity["status"],
): ManagedActivity => ({
  id,
  title: config.title,
  rewardType: "ldc",
  participationMode: config.participationMode ?? "password",
  forceDedicated: config.forceDedicated,
  status,
  version: 1,
  createdAt: new Date().toISOString(),
  openedAt: status === "draft" ? null : new Date().toISOString(),
  deadlineAt:
    status === "draft" ? null : new Date(Date.now() + 3_600_000).toISOString(),
  topicUrl: null,
  totalCount: 3,
  claimedCount: 0,
  author: {
    id: viewer.id,
    username: viewer.username,
    displayName: viewer.displayName,
    avatarUrl: null,
  },
  config,
});

const input = (extra: Partial<Input> = {}): Input => ({
  ...emptyActivityInput(),
  title: "周末红包",
  passwords: ["周末口令2026"],
  funding: "balance",
  merchantId: "",
  money: { mode: "fixed", totalAmount: "3.00", count: 3 },
  ...extra,
});

/**
 * A sender with 🐟额, the site's 加注 switch on or off; `saved`: their 红包
 * on 📝, or the one /new copies. Keeps what each save sent.
 */
async function mockSender(page: Page, raise: boolean, saved?: ManagedActivity) {
  await mockSession(page, { ...viewer, balance: true });
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({
      json: { enabled: true, available: true, availableMinor: 10_000, raise },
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
  const sent: Input[] = [];
  let current = saved;
  const save = (config: Input) => {
    sent.push(config);
    current = {
      ...(current ?? managed(config, "draft")),
      version: (current?.version ?? 0) + 1,
      config,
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
    current
      ? route.fulfill({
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
              deadlineAt: current.deadlineAt,
              quantity: { mode: "exact", total: 3, claimed: 0, remaining: 3 },
              beforeInfo: "",
            },
          },
        })
      : route.fulfill({ status: 404, json: { error: {} } }),
  );
  return sent;
}

/** /new up to 起个标题: 固定均分 from 🐟额, 1.00 LDC × 3, no 口令. */
async function fillNew(page: Page) {
  await openApp(page, "/new");
  await page
    .getByRole("button", { name: /^固定均分/ })
    .first()
    .click();
  await expect(page.getByRole("button", { name: /^🐟额/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.locator("#hb-fixed-unit").fill("1.00");
  await page.locator("#hb-fixed-count").fill("3");
  await page.keyboard.press("Enter");
  await page.getByLabel("口令 1").fill("周末口令2026");
  await page.keyboard.press("Enter");
  await expect(page.locator("#hb-title")).toBeVisible();
}

async function openSettings(page: Page) {
  await page
    .getByRole("button", { name: /更多设置/ })
    .first()
    .click();
  const sheet = page.getByRole("dialog", { name: "更多设置" });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** 发多少, where 允许加注 is: from the last step, back; on 📝, opened. */
const amountStep = (page: Page) => page.getByRole("button", { name: /发多少/ });

/** From 发多少 on to the last step again. */
async function toLastStep(page: Page) {
  const next = page.getByRole("button", { name: "下一步" }).first();
  await next.click();
  await expect(page.getByLabel("口令 1")).toBeVisible();
  await next.click();
  await expect(page.locator("#hb-title")).toBeVisible();
}

test.describe("允许加注 · 发多少", () => {
  test("从🐟额发才有，就在发多少里；开着时“模糊”是灰的，选了“模糊”它是灰的；收起的答案和存下的都带上", async ({
    page,
  }) => {
    const sent = await mockSender(page, true);
    await fillNew(page);
    const toggle = page.getByRole("switch", { name: "允许加注" });
    let sheet = await openSettings(page);
    // Once, where the source is picked; and no merchant pays from 🐟额.
    await expect(
      sheet.getByRole("switch", { name: "允许用令牌领" }),
    ).toBeVisible();
    await expect(toggle).toHaveCount(0);
    await expect(sheet.getByText("付款商户")).toHaveCount(0);
    const fuzzy = sheet.getByRole("button", { name: /^模糊/ });
    const note = sheet.getByText("“发多少”里的允许加注开着，不能选模糊。");
    await expect(note).toBeHidden();

    // 模糊 first: the switch is grey, says why, and leads there.
    await fuzzy.click();
    await sheet.getByRole("button", { name: "完成" }).click();
    await amountStep(page).click();
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "数量展示选了“模糊”，不能允许加注。",
    );
    await page.getByRole("button", { name: "改数量展示" }).click();
    sheet = page.getByRole("dialog", { name: "更多设置" });
    await sheet.getByRole("button", { name: /^精确/ }).click();
    await sheet.getByRole("button", { name: "完成" }).click();

    // On: 模糊 is.
    await expect(toggle).toHaveAccessibleDescription(
      "登录的人都能用自己的🐟额给这个红包加金额或者加名额，结束时没领完的都退给你。你自己随时能加注，不用打开这个。开放后也能改。",
    );
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toLastStep(page);
    await expect(amountStep(page)).toContainText("从🐟额发 · 允许加注");
    sheet = await openSettings(page);
    await expect(fuzzy).toBeDisabled();
    await expect(note).toBeVisible();
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({
      funding: "balance",
      allowRaise: true,
      quantityVisibility: "exact",
    });
  });

  test("打开后换成从商户发：这一项没有了，模糊能选，存下的不带，也不报错", async ({
    page,
  }) => {
    const sent = await mockSender(page, true);
    await fillNew(page);
    await amountStep(page).click();
    const toggle = page.getByRole("switch", { name: "允许加注" });
    await toggle.click();
    await page.getByRole("button", { name: /^LDC 商户/ }).click();
    await expect(toggle).toHaveCount(0);
    await toLastStep(page);
    await expect(amountStep(page)).not.toContainText("允许加注");
    const sheet = await openSettings(page);
    await expect(sheet.getByText("付款商户")).toBeVisible();
    await sheet.getByRole("button", { name: /^模糊/ }).click();
    await expect(sheet.getByText(/允许加注开着/)).toBeHidden();
    await sheet.getByRole("button", { name: "完成" }).click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).not.toHaveProperty("allowRaise");
    expect(sent[0]).toMatchObject({ quantityVisibility: "fuzzy" });
  });

  test("网站的加注关着：没有这一项；存过开着的照原来的送，改成模糊就送关", async ({
    page,
  }) => {
    const sent = await mockSender(
      page,
      false,
      managed(input({ allowRaise: true }), "active"),
    );
    await openApp(page, `/🧧/${encodeActivityEmoji(id)}/📝`);
    const title = page.locator("#hb-title");
    await amountStep(page).click();
    await expect(page.getByText("开放后不能修改。")).toBeVisible();
    await expect(page.getByRole("switch", { name: "允许加注" })).toHaveCount(0);
    await page.getByRole("button", { name: /起个标题/ }).click();
    await title.fill("改个标题");
    const saveButton = page.getByRole("button", { name: "保存修改" }).first();
    await saveButton.click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ title: "改个标题", allowRaise: true });

    // Nothing on screen says 允许加注 is on: 模糊 can be picked.
    const again = await openSettings(page);
    await again.getByRole("button", { name: /^模糊/ }).click();
    await again.getByRole("button", { name: "完成" }).click();
    await saveButton.click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toMatchObject({ quantityVisibility: "fuzzy" });
    expect(sent[1]).not.toHaveProperty("allowRaise");
  });

  test("开放后也能改：打开、关上都存得下", async ({ page }) => {
    const sent = await mockSender(page, true, managed(input(), "active"));
    await openApp(page, `/🧧/${encodeActivityEmoji(id)}/📝`);
    await page.getByText("进行中", { exact: true }).first().hover();
    await expect(
      shown(page, /数量展示、领取前人机验证和允许加注，还能改黑名单/),
    ).toBeVisible();
    // The amounts are shut, the switch in the same step is not.
    await expect(amountStep(page)).not.toHaveAccessibleName(/不能修改/);
    await amountStep(page).click();
    await expect(page.getByText("开放后金额不能修改。")).toBeVisible();
    await expect(page.locator("#hb-fixed-unit")).toBeDisabled();
    const saveButton = page.getByRole("button", { name: "保存修改" }).first();
    const toggle = page.getByRole("switch", { name: "允许加注" });
    for (const [index, on] of [true, false].entries()) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", String(on));
      await saveButton.click();
      await expect.poll(() => sent.length).toBe(index + 1);
      expect(sent[index]?.allowRaise).toBe(on ? true : undefined);
    }
  });

  for (const on of [true, false])
    test(`再发一个同样的：网站的加注${on ? "开着，允许加注带过来" : "关着，送关"}`, async ({
      page,
    }) => {
      const sent = await mockSender(
        page,
        on,
        managed(input({ allowRaise: true }), "active"),
      );
      await openApp(page, `/new?from=${id}`);
      const next = page.getByRole("button", { name: "下一步" }).first();
      await next.click();
      await expect(page.locator("#hb-fixed-unit")).toHaveValue("1.00");
      await next.click();
      await page.getByLabel("口令 1").fill("新口令2026");
      await page.keyboard.press("Enter");
      await expect(page.locator("#hb-title")).toBeVisible();
      if (on) await expect(amountStep(page)).toContainText("允许加注");
      else await expect(amountStep(page)).not.toContainText("允许加注");
      await page.getByRole("button", { name: "存草稿" }).first().click();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]?.allowRaise).toBe(on ? true : undefined);
    });
});

const admin: MockUser = {
  ...viewer,
  id: "admin-e2e",
  username: "admin",
  displayName: "测试管理员",
  isAdmin: true,
};

test.describe("网站管理的加注", () => {
  test("网站设置里“加注”在“🐟额红包”下面，打开后保存，发出去的带 raiseEnabled", async ({
    page,
  }) => {
    await mockSession(page, admin);
    let saved: Record<string, unknown> = {
      version: 4,
      topupEnabled: true,
      topupOpenEnabled: false,
      withdrawEnabled: true,
      topupFeePercent: 12,
      withdrawFeePercent: 12,
      withdrawMaxMinor: 100_000,
      hongbaoEnabled: true,
      raiseEnabled: false,
      transferEnabled: true,
      pageEnabled: true,
      tipEnabled: true,
      tipPasswordFreeEnabled: true,
      creditVerifyEnabled: false,
      claimConvertEnabled: false,
      claimConvertFeePercent: 15,
      updatedAt: Date.now() - 3_600_000,
    };
    const sent: Record<string, unknown>[] = [];
    await page.route("**/api/admin/**", (route) =>
      route.fulfill({ status: 404, json: { error: {} } }),
    );
    await page.route("**/api/admin/rate-limits", (route) =>
      route.fulfill({
        json: {
          config: {
            version: 1,
            homeIntervalSeconds: 5,
            activityIntervalSeconds: 2,
            updatedAt: Date.now() - 3_600_000,
            updatedByUserId: null,
          },
          recentChanges: [],
        },
      }),
    );
    await page.route("**/api/admin/claim-conversions", (route) =>
      route.fulfill({ status: 404, json: { error: {} } }),
    );
    await page.route("**/api/admin/balance/settings", (route) => {
      if (route.request().method() === "PATCH") {
        const { expectedVersion, ...next } = route.request().postDataJSON();
        sent.push(next);
        saved = {
          ...next,
          version: expectedVersion + 1,
          updatedAt: Date.now(),
        };
        return route.fulfill({ json: { settings: saved } });
      }
      return route.fulfill({
        json: {
          settings: saved,
          recentChanges: [],
          platformApp: null,
          owner: null,
        },
      });
    });
    await openApp(page, "/admin/settings?part=hongbao");
    const fish = page.getByRole("region", { name: "红包和打赏" });
    await expect(
      fish.getByRole("switch", { name: "🐟额红包" }),
    ).toHaveAccessibleDescription(
      "开着时，🐟额里有可用的人能用🐟额发红包。关掉后不能新建、开放，也不能加注，已经开放的照常能领、照常退回。",
    );
    await expect(
      fish.getByRole("switch", { name: /^(🐟额红包|加注)$/ }).nth(1),
    ).toHaveAccessibleName("加注");
    const toggle = fish.getByRole("switch", { name: "加注" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "开着时，红包作者能在🐟额红包上打开“允许加注”，也能给自己的🐟额红包加注。关掉后不能再加注，已经加的不变，红包照常领、照常退回。",
    );
    await toggle.click();
    await fish.getByRole("button", { name: "保存设置" }).click();
    await expect(fish.getByText("已保存，立即生效")).toBeVisible();
    expect(sent).toEqual([expect.objectContaining({ raiseEnabled: true })]);
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  });
});

test("操作记录：改了“加注”开关，写“加注 关 → 开”", async ({ page }) => {
  await mockSession(page, admin);
  await page.route(
    (url) => url.pathname === "/api/admin/audit",
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              type: "balance_settings",
              id: "change-raise",
              actorUserId: admin.id,
              actorDisplayName: admin.displayName,
              actorAvatarUrl: null,
              previousVersion: 4,
              nextVersion: 5,
              before: { hongbaoEnabled: true, raiseEnabled: false },
              after: { hongbaoEnabled: true, raiseEnabled: true },
              createdAt: Date.now(),
            },
          ],
          nextCursor: null,
          readAt: Date.now(),
          total: 1,
        },
      }),
  );
  await openApp(page, "/admin/audit");
  await expect(page.getByText("加注 关 → 开", { exact: true })).toBeVisible();
});

test("用户的🐟额明细：自己加的写“加注”，红包收到的写“收到加注（锁定）”", async ({
  page,
}) => {
  await mockSession(page, admin);
  const member: AdminUserListItem = {
    id: "user-raise",
    externalId: "1003",
    username: "xiaoman",
    displayName: "小满",
    avatarUrl: null,
    active: true,
    admin: false,
    createdAt: Date.now() - 48 * 3_600_000,
    lastLoginAt: Date.now() - 3_600_000,
    trustLevel: 2,
    silenced: false,
    profileSeenAt: Date.now() - 3_600_000,
    fish: null,
    plus: false,
  };
  await page.route(
    (url) => url.pathname === "/api/admin/users",
    (route) =>
      route.fulfill({
        json: {
          items: [member],
          nextCursor: null,
          readAt: Date.now(),
          total: 1,
        } satisfies AdminCursorList<AdminUserListItem>,
      }),
  );
  await page.route(
    (url) => url.pathname === `/api/admin/users/${member.id}`,
    (route) =>
      route.fulfill({
        json: {
          user: {
            ...member,
            counts: {
              authoredActivities: 1,
              claims: 0,
              registrations: 0,
              merchants: 0,
              paymentTasks: 0,
            },
            lastSeenAt: Date.now(),
            amounts: { sent: "0.00", received: "0.00" },
            tips: {
              cards: [],
              received: { count: 0, amountMinor: 0 },
              given: 0,
            },
          } satisfies AdminUserDetail,
        },
      }),
  );
  const record = (kind: string, title: string, amountMinor: number) => ({
    type: "hongbao",
    createdAt: Date.now(),
    hongbao: {
      id: `entry-${kind}`,
      kind,
      amountMinor,
      activityId: id,
      title,
      createdAt: Date.now(),
    },
  });
  await page.route(
    (url) => url.pathname === `/api/admin/balance/users/${member.id}`,
    (route) =>
      route.fulfill({
        json: {
          account: { availableMinor: 8700, lockedMinor: 4300 },
          member: null,
          apiKeys: [],
          invitedCount: 0,
          items: [
            record("raised", "别人的红包", -1300),
            record("raiseLocked", "周末红包", 3000),
          ],
          nextCursor: null,
        },
      }),
  );
  await openApp(page, "/admin/users?part=fish");
  await page.getByRole("button", { name: /小满/ }).click();
  const pane = page.getByRole("complementary", { name: "详情" });
  const rows = pane.getByRole("listitem");
  await expect(rows.filter({ hasText: "加注 · 别人的红包" })).toContainText(
    "13.00",
  );
  await expect(
    rows.filter({ hasText: "收到加注（锁定） · 周末红包" }),
  ).toContainText("30.00");
});

test("🐟额帮助：加注是什么、能不能撤回；发出未领会变大", async ({ page }) => {
  await mockSession(page, viewer);
  await openApp(page, "/help/fish#q-raise");
  const what = page.locator("#q-raise");
  await expect(what.getByRole("heading")).toHaveText("加注是什么？");
  await expect(what).toContainText(
    "往一个还没结束的🐟额红包里加🐟，可以加金额，也可以加名额，在红包页的“加注名单”里加。红包作者自己一直能加；在“发多少”里打开过“允许加注”的红包，登录的人都能加。代码判定红包只能加金额，还要它的判定器支持加注。加注名单是公开的。加注不换任何东西，你领取和中奖的机会不变。",
  );
  const undo = page.locator("#q-raise-undo");
  await expect(undo.getByRole("heading")).toHaveText("加注能撤回吗？");
  await expect(undo).toContainText(
    "不能。红包结束时没领完的，全部退回红包作者，加注的人加的也在里面。",
  );
  await expect(page.locator("#q-columns")).toContainText(
    "有人给你的红包加注，这个数也会变大。",
  );
});

// ── 开奖证明 ────────────────────────────────────────────────────────────

const author = { username: "xiaoman", displayName: "小满", avatarUrl: null };
const person = (index: number) => ({
  username: `p${index}`,
  displayName: `领取者${index}`,
  avatarUrl: null,
});
const raisesOf = (raises: Omit<ProofRaise, "user">[]): ProofRaise[] =>
  raises.map((raise) => ({
    ...raise,
    user: {
      id: `raiser-${raise.seq}`,
      username: `raiser${raise.seq}`,
      name: `加注者${raise.seq}`,
      avatar: null,
    },
  }));
const iso = (ms: number) => new Date(ms).toISOString();

const queueVector = raisedVectors.queues[0];
const drawVector = v3Vectors.draws[0];
if (!queueVector || !drawVector) throw new Error("Missing vectors");
const queueOpened = Date.parse(queueVector.openedAt);

type Queue = Extract<ActivityProofData, { kind: "queue" }>;
type Draw = Extract<ActivityProofData, { kind: "draw" }>;
const queueData: Queue = {
  kind: "queue",
  version: 3,
  stage: "ended",
  activity: {
    id: queueVector.activityId,
    title: "周末拼手气",
    author,
    openedAt: queueVector.openedAt,
    endedAt: iso(queueOpened + 3_600_000),
    money: queueVector.money as Queue["activity"]["money"],
  },
  commitment: queueVector.commitment,
  secret: queueVector.secret,
  raises: raisesOf(queueVector.raises as Omit<ProofRaise, "user">[]),
  queue: queueVector.queue.map((amountMinor, position) => ({
    position,
    amountMinor,
    claim:
      position < queueVector.claimed
        ? {
            user: person(position + 1),
            claimedAt: iso(queueOpened + (position + 1) * 60_000),
          }
        : null,
  })),
};
const drawData: Draw = {
  kind: "draw",
  version: 3,
  stage: "drawn",
  activity: {
    id: drawVector.activityId,
    title: "周五抽奖",
    author,
    deadlineAt: iso(queueOpened),
    closedAt: iso(queueOpened),
    money: drawVector.money as Draw["activity"]["money"],
  },
  drand: {
    chainHash:
      "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971",
    roundAt: iso(queueOpened + 2_000),
    ...drawVector.drand,
  },
  roster: {
    hash: drawVector.rosterHash,
    entries: drawVector.roster.map((entry) => ({
      ...entry,
      registeredAt: iso(queueOpened - 3_600_000 + entry.ordinal * 60_000),
      user: person(entry.ordinal),
    })),
  },
  raises: raisesOf(drawVector.raises as Omit<ProofRaise, "user">[]),
  raiseHash: drawVector.raiseHash,
  seed: drawVector.seed,
  result: {
    picked: drawVector.picked,
    amounts: drawVector.amounts,
    winners: drawVector.winners,
  },
};

/** The 红包, its /proof and drand's two nodes; `raise`: as everyone reads. */
async function mockProof(page: Page, data: Queue | Draw) {
  const running = data.kind === "queue" && data.stage === "running";
  const raises = data.raises ?? [];
  const activity = {
    id: data.activity.id,
    title: data.activity.title,
    rewardType: "ldc",
    funding: "balance",
    participationMode: "direct",
    status: running ? "active" : "ended",
    author: { id: "author-e2e", ...author },
    forceDedicated: false,
    topicUrl: null,
    openedAt: iso(queueOpened - 7_200_000),
    deadlineAt: iso(running ? Date.now() + 3_600_000 : queueOpened),
    beforeInfo: "",
    paymentMode: "simulation",
    rosterPreview: [],
    raise: {
      on: running,
      everyone: true,
      count: raises.length,
      people: raises.length,
      amount: "6.81",
      shares: 2,
    },
    ...(data.kind === "queue"
      ? {
          quantity: { mode: "exact", total: 8, claimed: 5, remaining: 3 },
          reward: {
            mode: "random",
            totalAmount: "15.69",
            count: 8,
            algorithm: "double_mean_v1",
          },
          drawProof: { kind: "queue", commitment: data.commitment },
        }
      : {
          quantity: { mode: "exact", total: 5, claimed: 5, remaining: 0 },
          reward: {
            mode: "timed_draw",
            totalAmount: "43.00",
            count: 5,
            algorithm: "double_mean_v1",
            participantLimit: null,
            distributeFullPool: false,
          },
          draw: {
            state: "completed",
            deadlineAt: data.activity.deadlineAt,
            closedAt: data.activity.closedAt,
            reason: "deadline",
            registeredCount: 7,
            winnerCount: 5,
            participantLimit: null,
          },
          drawProof: {
            kind: "draw",
            round: data.drand.round,
            roundAt: data.drand.roundAt,
            rosterHash: data.roster.hash,
          },
        }),
  };
  await page.route(/\/(drand\.cloudflare\.com|api\.drand\.sh)\//, (route) =>
    route.fulfill({
      json: drawVector?.drand,
      headers: { "Access-Control-Allow-Origin": "*" },
    }),
  );
  const base = `/api/activities/${data.activity.id}`;
  await page.route(`**${base}**`, (route) => {
    const rest = new URL(route.request().url()).pathname.slice(base.length);
    if (rest === "") return route.fulfill({ json: { activity } });
    if (rest === "/proof") return route.fulfill({ json: data });
    if (rest === "/participation")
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
  await mockSession(page, viewer);
  return `/🧧/${encodeActivityEmoji(data.activity.id)}`;
}

/** 🎲's 加注 section. */
const raiseSection = (page: Page) =>
  page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "加注", exact: true }) });

/** Running: the secrets, and what nobody claimed, come at the end. */
const runningQueue = (fuzzy = false): Queue => ({
  ...queueData,
  stage: "running",
  secret: null,
  queue: queueData.queue.filter((item) => item.claim),
  raises: (queueData.raises ?? []).map(
    ({ secret: _secret, amounts: _amounts, ...raise }) => {
      if (!fuzzy) return raise;
      const { id, seq, kind, at, user, commitment } = raise;
      return { id, seq, kind, at, user, ...(commitment ? { commitment } : {}) };
    },
  ),
});

test.describe("加过注的开奖证明", () => {
  const line = "原来的金额和顺序在开放时已经封存，加注按公开的算法加上去";

  test("名单弹窗：进行中说清加注怎么算，种子结束后公开", async ({ page }) => {
    const path = await mockProof(page, runningQueue());
    await openApp(page, path);
    await page.locator("#roster-entry").click();
    await expect(page.getByText(line)).toBeVisible();
    await page.getByRole("button", { name: /怎么发的/ }).click();
    await expect(
      page
        .getByRole("dialog", { name: "怎么发的" })
        .getByText(
          "原来的金额和顺序在开放时定好并封存，按领取先后依次发出。加的金额按公开的算法加到没领的份上，加的名额排在最后。结束后公开种子，到时可以连同每笔加注一起核对。",
        ),
    ).toBeVisible();
  });

  test("名单弹窗：结束后核对每批加注的封存值，按加注重算，一致", async ({
    page,
  }) => {
    const path = await mockProof(page, queueData);
    await openApp(page, path);
    await page.locator("#roster-entry").click();
    await expect(page.getByText(line)).toBeVisible();
    await page.getByRole("button", { name: /发放证明/ }).click();
    const proof = page.getByRole("dialog", { name: "发放证明" });
    await expect(
      proof.getByText(/结束后公开了种子，可以连同每笔加注一起核对。$/),
    ).toBeVisible();
    await proof.getByRole("button", { name: "自己验证" }).click();
    await expect(proof.getByRole("listitem")).toHaveText([
      "核对封存值",
      "核对每批加注的封存值",
      "重算金额和顺序",
      "按加注重算队列",
      "对照领取名单（5 人）",
    ]);
    await expect(proof.getByText("完全一致")).toBeVisible({ timeout: 8000 });
  });

  test("限时开奖：名单弹窗多核对加注指纹，一致", async ({ page }) => {
    const path = await mockProof(page, drawData);
    await openApp(page, path);
    await page.locator("#roster-entry").click();
    await page.getByRole("button", { name: /开奖证明/ }).click();
    const proof = page.getByRole("dialog", { name: "开奖证明" });
    await proof.getByRole("button", { name: "自己验证" }).click();
    await expect(proof.getByText("核对加注指纹")).toBeVisible();
    await expect(proof.getByText("完全一致")).toBeVisible({ timeout: 8000 });
  });

  test("🎲 拼手气：多一节“加注”，算法带上加注，在浏览器里验证一致", async ({
    page,
  }) => {
    const path = await mockProof(page, queueData);
    await openApp(page, `${path}/🎲`);
    await expect(
      page.getByRole("heading", { name: "算法：拼手气 v2，加注 v1" }),
    ).toBeVisible();
    await expect(page.getByText(/ 8 份 · 总额 15\.69 LDC$/)).toBeVisible();
    const raises = raiseSection(page);
    const rows = raises.getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("加注者1");
    await expect(rows.nth(0)).toContainText("加金额 1.30");
    await expect(rows.nth(0)).toContainText("这时已经领走 2 份");
    await expect(rows.nth(0)).not.toContainText("封存值");
    await expect(rows.nth(1)).toContainText("加名额 2 份，共 4.50");
    await expect(rows.nth(1)).toContainText(
      (queueData.raises?.[1]?.commitment ?? "").slice(0, 8),
    );
    await page.getByRole("button", { name: "在浏览器里验证" }).click();
    await expect(page.getByText("完全一致")).toBeVisible({ timeout: 8000 });
    await expect(page.getByText("核对每批加注的封存值")).toBeVisible();
    await expect(page.getByText("按加注重算队列")).toBeVisible();
  });

  test("🎲 限时开奖 v3：多一行“加注指纹”，奖池和名额算上加注，验证一致", async ({
    page,
  }) => {
    const path = await mockProof(page, drawData);
    await openApp(page, `${path}/🎲`);
    await expect(
      page.getByRole("heading", { name: "算法：限时开奖 v3" }),
    ).toBeVisible();
    await expect(
      page.getByText(/ 抽 5 人 · 奖池 43 LDC$|43\.00 LDC$/),
    ).toBeVisible();
    await expect(page.getByText(drawVector.raiseHash)).toBeVisible();
    const raises = raiseSection(page);
    await expect(raises.getByRole("listitem").last()).toContainText(
      `加中奖名额 2 个，共 ${formatAmount(2000)}`,
    );
    await page.getByRole("button", { name: "在浏览器里验证" }).click();
    await expect(page.getByText("核对加注指纹")).toBeVisible();
    await expect(page.getByText("完全一致")).toBeVisible({ timeout: 8000 });
  });

  test("🎲 改过一笔加注就对不上；版本不认识时说要用新版的验证脚本", async ({
    page,
  }) => {
    const path = await mockProof(page, {
      ...queueData,
      raises: (queueData.raises ?? []).map((raise) =>
        raise.seq === 1 ? { ...raise, amountMinor: 131 } : raise,
      ),
    });
    await openApp(page, `${path}/🎲`);
    await page.getByRole("button", { name: "在浏览器里验证" }).click();
    await expect(page.getByText("对不上", { exact: true })).toBeVisible({
      timeout: 8000,
    });

    await mockProof(page, { ...queueData, version: 4 as 3 });
    await openApp(page, `${path}/🎲`);
    await page.getByRole("button", { name: "在浏览器里验证" }).click();
    await expect(page.getByText("这份数据要用新版的验证脚本。")).toBeVisible();
    await expect(page.getByText("对不上", { exact: true })).toBeHidden();
  });

  test("🎲 模糊的红包进行中：只说谁、哪一种、什么时候和封存值，不说数", async ({
    page,
  }) => {
    const path = await mockProof(page, runningQueue(true));
    await openApp(page, `${path}/🎲`);
    const raises = raiseSection(page);
    const rows = raises.getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("加金额");
    await expect(rows.nth(1)).toContainText("封存值");
    await expect(raises).not.toContainText("共");
    await expect(raises).not.toContainText("已经领走");
    await expect(raises).not.toContainText("1.30");
    await expect(shown(page, "没领的份额结束后公开。")).toBeVisible();
    await expect(
      page.getByText(/ 开放时 6 份 · 开放时总额 8\.88 LDC$/),
    ).toBeVisible();
  });
});
