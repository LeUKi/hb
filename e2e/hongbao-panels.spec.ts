import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
  type ActivityPayoutSummary,
  type AuthorClaim,
  type ClaimDetail,
  emptyActivityInput,
  encodeActivityEmoji,
  type ManagedActivity,
  type PaymentView,
  type PublicActivity,
  type PublicRecipient,
  type PublicRecipientList,
  type RegistrationDetail,
  type RosterPlace,
} from "../packages/contracts/src";
import { type MockUser, mockSession, openApp, viewer } from "./support/app";

// The panels of one 红包 around its cover, on a 红包 many took part in: the
// 名单 past its first 20 rows, 发放情况 for its sender, 我的结果, 分享 once
// it is over (docs/redesign/05-hongbao.md §3, §5, §7, §13).

const id = "77777777-5555-4666-8777-888888888888";
const code = encodeActivityEmoji(id);
const path = `/🧧/${code}`;
const merchantId = "55555555-6666-4777-8888-999999999999";
const author: MockUser = {
  id: "author-e2e",
  username: "author",
  displayName: "小满",
  avatarUrl: null,
  isAdmin: false,
};
const phone = { width: 390, height: 844 };
const openedMs = Date.now() - 60 * 60_000;
const at = (index: number) => new Date(openedMs + index * 1000).toISOString();

const paid = (index: number): PaymentView => ({
  id: `payment-${index}`,
  mode: "real",
  status: "confirmed",
  reason: null,
  confirmedAt: at(index + 5),
});

type Options = {
  who: MockUser | null;
  count?: number;
  amountOf?: (index: number) => string;
  /** The viewer's own place among them, from 0. */
  own?: number;
  activity?: Partial<PublicActivity>;
  managed?: Partial<ManagedActivity>;
  passwords?: string[];
  payments?: (index: number) => PaymentView | undefined;
  titles?: PublicRecipientList["titles"];
  place?: RosterPlace;
  payouts?: ActivityPayoutSummary;
  registration?: RegistrationDetail;
  claim?: Partial<ClaimDetail>;
};

function activityOf(options: Options): PublicActivity {
  const count = options.count ?? 23;
  return {
    id,
    title: "周末红包",
    rewardType: "ldc",
    participationMode: options.passwords ? "password" : "direct",
    status: "active",
    author: {
      id: author.id,
      username: author.username,
      displayName: author.displayName,
      avatarUrl: null,
    },
    forceDedicated: false,
    topicUrl: null,
    openedAt: new Date(openedMs).toISOString(),
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    quantity: { mode: "exact", total: 50, claimed: count, remaining: 27 },
    reward: {
      mode: "random",
      totalAmount: "500.00",
      count: 50,
      algorithm: "double_mean_v1",
    },
    beforeInfo: "",
    paymentMode: "real",
    rosterPreview: [0, 1, 2].map((index) => ({
      id: `claim-${index}`,
      username: `user_${index}`,
      displayName: `领取者${index}`,
      avatarUrl: null,
    })),
    ...options.activity,
  };
}

/** One 红包's reads; `state` may change what the next ones say. */
async function mockPanels(page: Page, options: Options) {
  const count = options.count ?? 23;
  const amountOf = options.amountOf ?? ((index) => `${(index % 9) + 1}.00`);
  const state = {
    activity: activityOf(options),
    payouts: options.payouts,
    reads: { payouts: 0, place: 0, recipients: 0 },
    sockets: [] as WebSocketRoute[],
    push() {
      state.sockets
        .at(-1)
        ?.send(JSON.stringify({ type: "activity", activity: state.activity }));
    },
  };
  // Those that came back: the dev build mounts twice (StrictMode) and drops
  // the first.
  page.on("requestfinished", (request) => {
    if (new URL(request.url()).pathname.endsWith("/place"))
      state.reads.place += 1;
  });
  await mockSession(page, options.who);
  await page.routeWebSocket(/\/api\/activities\/[^/]+\/live/, (ws) => {
    state.sockets.push(ws);
    ws.onMessage((message) => {
      if (message === "ping") ws.send("pong");
    });
  });
  const recipients: PublicRecipient[] = Array.from({ length: count }, (_, i) =>
    i === options.own
      ? {
          id: "claim-mine",
          username: viewer.username,
          displayName: viewer.displayName,
          avatarUrl: null,
          claimedAt: at(i),
          amount: amountOf(i),
          ...(options.titles?.highestClaimIds.includes("claim-mine")
            ? { title: "highest" as const }
            : {}),
        }
      : {
          id: `claim-${i}`,
          username: `user_${i}`,
          displayName: `领取者${i}`,
          avatarUrl: null,
          claimedAt: at(i),
          amount: amountOf(i),
        },
  );
  const pageOf = <T>(items: T[], url: URL) => {
    const from = Number(url.searchParams.get("cursor") ?? 0);
    return {
      items: items.slice(from, from + 20),
      nextCursor: items.length > from + 20 ? String(from + 20) : null,
    };
  };
  const claim: ClaimDetail | null =
    options.own === undefined
      ? null
      : {
          id: "claim-mine",
          activity: { id, title: "周末红包", status: state.activity.status },
          rewardType: "ldc",
          claimedAt: at(options.own),
          amount: amountOf(options.own),
          afterClaimInfo: "",
          payment: paid(options.own),
          ...options.claim,
        };
  await page.route(`**/api/activities/${id}**`, (route) => {
    const url = new URL(route.request().url());
    const rest = url.pathname.slice(`/api/activities/${id}`.length);
    if (rest === "")
      return route.fulfill({ json: { activity: state.activity } });
    if (rest.startsWith("/participation"))
      return route.fulfill({
        json: { claim, registration: options.registration ?? null },
      });
    if (rest === "/passwords")
      return route.fulfill({
        json: {
          passwords: (options.passwords ?? []).map((text) => ({
            text,
            isClaimPassword: false,
            isSolved: false,
          })),
          hiddenCount: 0,
          canSolve: false,
        },
      });
    if (rest === "/recipients") {
      state.reads.recipients += 1;
      return route.fulfill({
        json: {
          ...pageOf(recipients, url),
          titles: options.titles ?? {
            highestClaimIds: [],
            lowestClaimIds: [],
          },
        } satisfies PublicRecipientList,
      });
    }
    if (rest === "/registrations")
      return route.fulfill({
        json: pageOf(
          recipients.map(({ id: claimId, claimedAt, amount: _, ...one }) => ({
            ...one,
            id: claimId.replace("claim", "registration"),
            registeredAt: claimedAt,
          })),
          url,
        ),
      });
    if (rest === "/place") return route.fulfill({ json: options.place ?? {} });
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  const managed: ManagedActivity = {
    id,
    title: "周末红包",
    rewardType: "ldc",
    participationMode: state.activity.participationMode,
    ...(state.activity.funding ? { funding: state.activity.funding } : {}),
    ...(state.activity.points ? { points: state.activity.points } : {}),
    forceDedicated: false,
    status: state.activity.status,
    version: 2,
    createdAt: at(0),
    openedAt: state.activity.openedAt,
    deadlineAt: state.activity.deadlineAt,
    topicUrl: null,
    totalCount: 50,
    claimedCount: count,
    author: state.activity.author,
    reward: state.activity.reward,
    draw: state.activity.draw,
    config: {
      ...emptyActivityInput(),
      title: "周末红包",
      passwords: options.passwords ?? [],
      merchantId: state.activity.funding ? "" : merchantId,
      money: {
        mode: "random",
        totalAmount: "500.00",
        count: 50,
        algorithm: "double_mean_v1",
      },
    },
    ...options.managed,
  };
  await page.route(`**/api/me/activities/${id}**`, (route) => {
    const url = new URL(route.request().url());
    const rest = url.pathname.slice(`/api/me/activities/${id}`.length);
    if (options.who?.id !== author.id)
      return route.fulfill({ status: 404, json: { error: {} } });
    if (rest === "") return route.fulfill({ json: { activity: managed } });
    if (rest === "/claims")
      return route.fulfill({
        json: pageOf(
          recipients.map(
            (one, index): AuthorClaim => ({
              id: one.id,
              activity: {
                id,
                title: "周末红包",
                status: state.activity.status,
              },
              rewardType: "ldc",
              claimedAt: one.claimedAt,
              amount: amountOf(index),
              ...(options.passwords
                ? {
                    sourcePassword:
                      options.passwords[index % options.passwords.length],
                  }
                : {}),
              payment: options.payments ? options.payments(index) : paid(index),
              claimant: {
                id: `u-${index}`,
                username: one.username,
                displayName: one.displayName,
                avatarUrl: null,
              },
            }),
          ),
          url,
        ),
      });
    if (rest === "/registrations")
      return route.fulfill({
        json: pageOf(
          recipients.map((one, index) => ({
            id: `registration-${index}`,
            activity: { id, title: "周末红包", status: state.activity.status },
            registeredAt: one.claimedAt,
            status: "registered",
            drawAt: null,
            claim: null,
            ...(options.passwords
              ? {
                  sourcePassword:
                    options.passwords[index % options.passwords.length],
                }
              : {}),
            participant: {
              id: `u-${index}`,
              username: one.username,
              displayName: one.displayName,
              avatarUrl: null,
            },
          })),
          url,
        ),
      });
    if (rest === "/payout-summary") {
      state.reads.payouts += 1;
      return state.payouts
        ? route.fulfill({ json: state.payouts })
        : route.fulfill({ status: 500, json: { error: {} } });
    }
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  return state;
}

const summary = (
  change: Partial<ActivityPayoutSummary> = {},
): ActivityPayoutSummary => ({
  confirmed: { count: 23, amount: "261.44" },
  open: { count: 0, amount: "0.00" },
  failed: { count: 0, amount: "0.00" },
  moving: 0,
  claimed: 23,
  registered: null,
  ...change,
});

const draw = (
  state: "waiting" | "completed",
  registered: number,
): Partial<PublicActivity> => ({
  status: state === "completed" ? "ended" : "active",
  quantity: {
    mode: "exact",
    total: 5,
    claimed: state === "completed" ? 5 : 0,
    remaining: state === "completed" ? 0 : 5,
  },
  reward: {
    mode: "timed_draw",
    totalAmount: "500.00",
    count: 5,
    algorithm: "double_mean_v1",
  },
  draw: {
    state,
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    closedAt: state === "completed" ? at(3000) : null,
    reason: state === "completed" ? "deadline" : null,
    registeredCount: registered,
    winnerCount: state === "completed" ? 5 : null,
    participantLimit: null,
  },
});

const openRoster = async (page: Page, name: RegExp) => {
  await page.locator("#roster-entry").click();
  const roster = page.getByRole("dialog", { name });
  await expect(roster).toBeVisible();
  return roster;
};

test.describe("名单", () => {
  test("自己在第 91 个：我的结果有手气王；名单里先固定显示自己的位置，滑到那一行就收起", async ({
    page,
  }) => {
    const state = await mockPanels(page, {
      who: viewer,
      count: 100,
      own: 90,
      amountOf: (index) => (index === 90 ? "88.00" : "1.00"),
      titles: { highestClaimIds: ["claim-mine"], lowestClaimIds: [] },
      place: { claims: 91 },
      activity: {
        status: "ended",
        quantity: { mode: "exact", total: 100, claimed: 100, remaining: 0 },
      },
    });
    await openApp(page, path);
    await expect(
      page.locator("[data-hb-part=result]").getByText("手气王"),
    ).toBeVisible();
    // Only the 名单 asks for a place.
    expect(state.reads.place).toBe(0);
    // Reads that came through: StrictMode's first mount drops its own.
    let places = 0;
    page.on("requestfinished", (request) => {
      if (request.url().endsWith("/place")) places += 1;
    });
    const roster = await openRoster(page, /领取名单/);
    const own = roster.getByRole("region", { name: "你在名单里的位置" });
    await expect(own).toContainText("第91位");
    await expect(own).toContainText(viewer.displayName);
    await expect(own).toContainText("88.00");
    const list = roster.locator(".view-scroll");
    const row = roster
      .getByRole("listitem")
      .filter({ hasText: viewer.displayName });
    // 20 more each time the end nears, until all are in; then to the row, once
    // the last ones have grown in.
    await expect(async () => {
      await list.evaluate((element) =>
        element.scrollTo(0, element.scrollHeight),
      );
      await expect(roster.getByText("共 100 人").last()).toBeInViewport({
        timeout: 300,
      });
    }).toPass();
    await expect(async () => {
      await row.scrollIntoViewIfNeeded();
      await expect(own).toHaveCount(0, { timeout: 300 });
    }).toPass();
    expect(places).toBe(1);
  });

  test("自己在第 31 个：那一行提前读到了、还没滑到，照样先固定显示；滑到了就收起，滑回去也不再出来", async ({
    page,
  }) => {
    await page.setViewportSize(phone);
    await mockPanels(page, {
      who: viewer,
      count: 45,
      own: 30,
      place: { claims: 31 },
      activity: { status: "ended" },
    });
    await openApp(page, path);
    const roster = await openRoster(page, /领取名单/);
    const own = roster.getByRole("region", { name: "你在名单里的位置" });
    const row = roster
      .getByRole("listitem")
      .filter({ hasText: viewer.displayName });
    await expect(row).toBeAttached();
    await expect(row).not.toBeInViewport();
    await expect(own).toContainText("第31位");
    await row.scrollIntoViewIfNeeded();
    await expect(own).toHaveCount(0);
    await roster
      .locator(".view-scroll")
      .evaluate((element) => element.scrollTo(0, 0));
    await expect(row).not.toBeInViewport();
    await expect(own).toHaveCount(0);
  });

  test("中奖名单：第 21 个以后接着前面的名次，不按读到的重新排", async ({
    page,
  }) => {
    await mockPanels(page, {
      who: null,
      count: 25,
      // As the API pages them: best prize first, equal ones by time.
      amountOf: (index) => `${50 - index}.00`,
      activity: {
        ...draw("completed", 60),
        draw: {
          ...(draw("completed", 60).draw as NonNullable<
            PublicActivity["draw"]
          >),
          winnerCount: 25,
        },
      },
    });
    await openApp(page, path);
    const roster = await openRoster(page, /中奖名单/);
    await expect(
      roster.getByText(/^报名 60 人 · 25 人中奖 · 共 500\.00 LDC/),
    ).toBeVisible();
    const rows = roster.getByRole("listitem");
    await expect(rows.first()).toContainText("第1位");
    await roster
      .locator(".view-scroll")
      .evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(rows).toHaveCount(25);
    await expect(rows.nth(20)).toContainText("第21位");
    await expect(rows.nth(20)).toContainText("30.00");
  });

  test("1,000 以上的金额：手机上不超出弹窗，也不超出表头单位的右边", async ({
    page,
  }) => {
    await page.setViewportSize(phone);
    await mockPanels(page, {
      who: null,
      amountOf: (index) => (index % 2 ? "120.00" : "20000.00"),
      activity: {
        reward: {
          mode: "random",
          totalAmount: "250000.00",
          count: 50,
          algorithm: "double_mean_v1",
        },
      },
    });
    await openApp(page, path);
    const roster = await openRoster(page, /领取名单/);
    await expect(roster.getByText("20,000.00").first()).toBeVisible();
    // Settled: the dialog grows in.
    await page.waitForTimeout(600);
    const edges = await roster.evaluate((dialog) => {
      const right = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect().right;
      };
      const texts = [...dialog.querySelectorAll("span")].filter(
        (element) => element.children.length <= 1,
      );
      const unit = texts.find((element) => element.textContent === "LDC");
      return {
        dialog: dialog.getBoundingClientRect().right,
        unit: unit ? right(unit) : 0,
        amounts: texts
          .filter((element) =>
            /^(20,000|120)\.00/.test(element.textContent ?? ""),
          )
          .map((element) => {
            const text = element.firstChild;
            if (!text) return 0;
            const range = document.createRange();
            range.selectNode(text);
            return range.getBoundingClientRect().right;
          }),
      };
    });
    expect(edges.amounts.length).toBeGreaterThan(10);
    for (const edge of edges.amounts) {
      expect(edge).toBeLessThanOrEqual(edges.unit + 1);
      expect(edge).toBeLessThan(edges.dialog);
    }
  });

  test("红包作者：长口令隐藏时没有 ⌄，显示后能展开全文，再隐藏就收起", async ({
    page,
  }) => {
    await page.setViewportSize(phone);
    const long = "口令藏在帖子一楼最后一句话里面的那几个字";
    await mockPanels(page, {
      who: author,
      passwords: [long, "短口令"],
      payouts: summary(),
    });
    await openApp(page, path);
    const roster = await openRoster(page, /领取名单/);
    const row = roster.getByRole("listitem").first();
    const open = row.getByRole("button", { name: "展开完整的口令" });
    await expect(row).toContainText("口令");
    await expect(open).toHaveCount(0);
    const eye = roster.getByRole("button", { name: "显示名单里的口令" });
    await eye.click();
    await expect(open).toBeVisible();
    await expect(
      roster
        .getByRole("listitem")
        .nth(1)
        .getByRole("button", { name: "展开完整的口令" }),
    ).toHaveCount(0);
    // The line itself: while it scrambles in, a copy for screen readers has
    // the text too.
    const line = row.locator(".font-mono").filter({ hasText: long });
    const cut = () =>
      line.evaluate((element) => element.scrollWidth > element.clientWidth);
    await expect.poll(cut).toBe(true);
    await open.click();
    await expect(row.getByRole("button", { name: "收起口令" })).toBeVisible();
    await expect.poll(cut).toBe(false);
    await eye.click();
    await expect(row.getByRole("button", { name: /口令/ })).toHaveCount(0);
    await eye.click();
    await expect(open).toHaveAttribute("aria-expanded", "false");
  });

  test("红包作者：口令一行放得下就没有 ⌄，窄的手机上放不下才有；隐藏时只画整个的字", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    const text = "HB-2026-XMAS";
    await mockPanels(page, {
      who: author,
      passwords: [text],
      payouts: summary(),
    });
    await openApp(page, path);
    const roster = await openRoster(page, /领取名单/);
    const row = roster.getByRole("listitem").first();
    // Each letter is 0.75em wide: none is cut in the middle.
    const letters = await row
      .locator(".font-mono > span[aria-hidden=true]")
      .evaluate(
        (element) =>
          element.getBoundingClientRect().width /
          (Number.parseFloat(getComputedStyle(element).fontSize) * 0.75),
      );
    expect(letters).toBeGreaterThan(4);
    expect(letters).toBeLessThan(8);
    expect(Math.abs(letters - Math.round(letters))).toBeLessThan(0.05);
    await roster.getByRole("button", { name: "显示名单里的口令" }).click();
    const open = row.getByRole("button", { name: "展开完整的口令" });
    await expect(open).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    const line = row.locator(".font-mono").filter({ hasText: text });
    const fits = () =>
      line.evaluate((element) => element.scrollWidth <= element.clientWidth);
    await expect.poll(fits).toBe(true);
    // Once the columns have reached their new widths, not on the way there.
    await page.waitForTimeout(800);
    await expect(open).toHaveCount(0);
    expect(await fits()).toBe(true);
  });

  test("最窄的手机：自己那一行的标签放不下时换一行，不盖住用时", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await mockPanels(page, {
      who: viewer,
      own: 0,
      titles: { highestClaimIds: ["claim-mine"], lowestClaimIds: [] },
    });
    await openApp(page, path);
    const roster = await openRoster(page, /领取名单/);
    const row = roster.getByRole("listitem").first();
    await expect(row.locator(".title-badge").first()).toBeVisible();
    const edges = await row.evaluate((element) => {
      const marks = [...element.querySelectorAll(".title-badge, .chip")];
      const time = [...element.querySelectorAll("span")].find((one) =>
        one.firstElementChild?.textContent?.startsWith("用时"),
      );
      const text = document.createRange();
      if (time?.lastChild) text.selectNode(time.lastChild);
      return {
        marks: marks.map((mark) => mark.getBoundingClientRect().right),
        time: text.getBoundingClientRect().left,
        bottom: element.getBoundingClientRect().bottom,
        lowest: Math.max(
          ...marks.map((mark) => mark.getBoundingClientRect().bottom),
        ),
      };
    });
    expect(edges.marks.length).toBeGreaterThan(1);
    expect(edges.time).toBeGreaterThan(0);
    for (const mark of edges.marks) expect(mark).toBeLessThan(edges.time);
    expect(edges.lowest).toBeLessThanOrEqual(edges.bottom);
  });

  test("红包作者看报名名单：只说多显示口令，不说付款状态；不用口令的没有这一行", async ({
    page,
  }) => {
    await mockPanels(page, {
      who: author,
      passwords: ["周末口令2026"],
      activity: draw("waiting", 23),
    });
    await openApp(page, path);
    const roster = await openRoster(page, /报名名单/);
    await expect(
      roster.getByText(
        "这是你发的红包，每个人下面会多显示口令，只有你能看到。",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      roster.getByText(/^报名 23 人 · 抽 5 人 · 共 500\.00 LDC/),
    ).toBeVisible();
    // Closed first: the same address opened again has its 弹窗 open too.
    await roster.getByRole("button", { name: "关闭" }).click();
    await expect(roster).toBeHidden();
    await mockPanels(page, { who: author, activity: draw("waiting", 23) });
    await openApp(page, path);
    const direct = await openRoster(page, /报名名单/);
    await expect(direct.getByText("领取者0")).toBeVisible();
    await expect(
      direct.getByText("这是你发的红包", { exact: false }),
    ).toHaveCount(0);
  });

  test("三方积分没发出去的：红包作者点状态字看原因，再点收起", async ({
    page,
  }) => {
    const points = {
      id: "points-stars",
      name: "星星积分",
      unit: "星星",
      step: 100,
      host: "stars.example.com",
    };
    await mockPanels(page, {
      who: author,
      amountOf: () => "20.00",
      activity: { funding: "points", points },
      payments: (index) =>
        index === 0
          ? {
              id: "pp_0",
              mode: "real",
              status: "failed",
              reason: "insufficient",
              confirmedAt: null,
            }
          : { ...paid(index), id: `pp_${index}` },
      payouts: summary({
        confirmed: { count: 22, amount: "440.00" },
        failed: { count: 1, amount: "20.00" },
      }),
    });
    await openApp(page, path);
    // No 付款记录 for them: the way is the 名单.
    await page.getByRole("button", { name: "1 笔发放失败" }).click();
    const roster = page.getByRole("dialog", { name: /领取名单/ });
    const row = roster.getByRole("listitem").first();
    const why = row.getByText(
      "你在 stars.example.com 的余额不足，这份奖励没有发出。",
    );
    const state = row.getByRole("button", { name: "发放失败" });
    await expect(why).toHaveCount(0);
    await state.click();
    await expect(why).toBeVisible();
    await state.click();
    await expect(why).toHaveCount(0);
    await expect(
      roster
        .getByRole("listitem")
        .nth(1)
        .getByRole("button", { name: "已发放" }),
    ).toHaveCount(0);
  });
});

test.describe("发放情况", () => {
  test("都发完了是一句话；有没发完的写发到几笔，点过去是付款记录里那几笔", async ({
    page,
  }) => {
    const state = await mockPanels(page, { who: author, payouts: summary() });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(tools.getByText("已发放 23 笔，共 261.44 LDC")).toBeVisible();
    expect(state.reads.payouts).toBe(1);
    state.payouts = summary({
      confirmed: { count: 16, amount: "201.44" },
      open: { count: 5, amount: "48.00" },
      failed: { count: 2, amount: "12.00" },
      moving: 5,
    });
    await page.reload();
    await expect(tools.getByText("已发放 16 / 23 笔")).toBeVisible();
    await expect(
      tools.getByRole("link", { name: "5 笔未完成" }),
    ).toHaveAttribute("href", `/🧧/${code}/🧾?filter=open`);
    await expect(
      tools.getByRole("link", { name: "2 笔发放失败" }),
    ).toHaveAttribute("href", `/🧧/${code}/🧾?filter=failed`);
  });

  test("不按时间重读：连着实况说付款变了，才在上一次读完 15 秒后再读一次", async ({
    page,
  }) => {
    // 17 s of quiet, then up to 15 s more: a second read may come at 15 s.
    test.setTimeout(60_000);
    const state = await mockPanels(page, {
      who: author,
      payouts: summary({
        confirmed: { count: 16, amount: "201.44" },
        open: { count: 7, amount: "60.00" },
        moving: 7,
      }),
    });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(tools.getByText("已发放 16 / 23 笔")).toBeVisible();
    await expect.poll(() => state.sockets.length).toBe(1);
    // Nothing is said to have moved: nothing is read, however long.
    await page.waitForTimeout(17_000);
    const before = state.reads.payouts;
    expect(before).toBeLessThanOrEqual(2);
    state.payouts = summary();
    state.sockets[0]?.send(JSON.stringify({ type: "mine", payment: true }));
    await expect(tools.getByText("已发放 23 笔，共 261.44 LDC")).toBeVisible({
      timeout: 17_000,
    });
    expect(state.reads.payouts).toBe(before + 1);
  });

  test("结束后：名单前 20 行都发完了、后面还有在发的，实况照样连着；都发完了就不连", async ({
    page,
  }) => {
    const state = await mockPanels(page, {
      who: author,
      count: 40,
      activity: { status: "ended" },
      payouts: summary({
        confirmed: { count: 37, amount: "201.44" },
        open: { count: 3, amount: "60.00" },
        moving: 3,
        claimed: 40,
      }),
    });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(tools.getByText("已发放 37 / 40 笔")).toBeVisible();
    await expect.poll(() => state.sockets.length).toBe(1);
    state.payouts = summary({ claimed: 40 });
    await page.reload();
    await expect(tools.getByText("已发放 23 笔，共 261.44 LDC")).toBeVisible();
    await page.waitForTimeout(1_500);
    expect(state.sockets.length).toBe(1);
  });

  test("🐟额红包写发出多少、还剩多少，结束后写退回多少", async ({ page }) => {
    const state = await mockPanels(page, {
      who: author,
      activity: { funding: "balance" },
      payouts: summary({ left: { amount: "238.56", returned: false } }),
    });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(
      tools.getByText("已发出 261.44 LDC，还剩 238.56 LDC"),
    ).toBeVisible();
    state.activity = { ...state.activity, status: "ended" };
    state.payouts = summary({ left: { amount: "238.56", returned: true } });
    await page.reload();
    await expect(
      tools.getByText("已发出 261.44 LDC，退回🐟额 238.56 LDC"),
    ).toBeVisible();
    // Nobody took any: the line is there all the same.
    state.activity = { ...state.activity, rosterPreview: [] };
    state.payouts = summary({
      confirmed: { count: 0, amount: "0.00" },
      claimed: 0,
      left: { amount: "500.00", returned: true },
    });
    await page.reload();
    await expect(
      tools.getByText("没有发出，退回🐟额 500.00 LDC"),
    ).toBeVisible();
  });

  test("领完以后余额才不够：红包页照样写有几份没发、到什么时候终止", async ({
    page,
  }) => {
    const stopAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const state = await mockPanels(page, {
      who: author,
      activity: { status: "ended" },
      payouts: summary({
        confirmed: { count: 18, amount: "200.24" },
        open: { count: 5, amount: "61.20" },
        held: { count: 5, amount: "61.20", stopAt },
      }),
    });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(tools.getByText("商户余额不足，奖励发放已暂停")).toBeVisible();
    await expect(
      tools.getByText(
        /有 5 份奖励（共 61\.20 LDC）因你的 Credit 余额不足暂未发放。补足余额后系统会自动继续发放；到 .+ 仍未成功，就终止发放。/,
      ),
    ).toBeVisible();
    // Its time over and it waits still (暂停付款 holds the stop): no time.
    state.payouts = summary({
      confirmed: { count: 18, amount: "200.24" },
      open: { count: 5, amount: "61.20" },
      held: { count: 5, amount: "61.20", stopAt: null },
    });
    await page.reload();
    await expect(
      tools.getByText(
        "有 5 份奖励（共 61.20 LDC）因你的 Credit 余额不足暂未发放。补足余额后系统会自动继续发放；已经等了 3 天，请尽快补足，否则就终止发放。",
      ),
    ).toBeVisible();
    // Over the whole wait: how many ended, and the way to just those.
    state.activity = { ...state.activity, fundsStopped: true };
    state.payouts = summary({
      confirmed: { count: 18, amount: "200.24" },
      failed: { count: 5, amount: "61.20" },
      stopped: { count: 5, amount: "61.20" },
    });
    await page.reload();
    await expect(
      tools.getByText(/5 份奖励（共 61\.20 LDC）已终止发放，不再重试。/),
    ).toBeVisible();
    await expect(
      tools.getByRole("link", { name: "看发放失败的付款" }),
    ).toHaveAttribute("href", `/🧧/${code}/🧾?filter=failed`);
  });

  test("进行中的红包余额不足：写到什么时候终止，那个时间过了还停着就不写时间", async ({
    page,
  }) => {
    const waits = (stopAt: string | null) => ({
      activity: { fundsPaused: { stopAt } },
      payouts: summary({
        confirmed: { count: 18, amount: "200.24" },
        open: { count: 5, amount: "61.20" },
        held: { count: 5, amount: "61.20", stopAt },
      }),
    });
    // A date, not 明天, and with its year when that is the next one's.
    const until = waits(new Date(Date.now() + 3 * 86_400_000).toISOString());
    const state = await mockPanels(page, { who: author, ...until });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(
      tools.getByText(
        /未发放的奖励全部发出后，领取自动恢复。系统将自动重试至 (\d+年)?\d+月\d+日 \d\d:\d\d；届时仍未成功，未发放的奖励将终止发放，红包也将结束。$/,
      ),
    ).toBeVisible();
    const over = waits(null);
    state.activity = { ...state.activity, ...over.activity };
    state.payouts = over.payouts;
    await page.reload();
    await expect(
      tools.getByText(
        /未发放的奖励全部发出后，领取自动恢复。已经等了 3 天，请尽快补足，否则未发放的奖励将终止发放，红包也将结束。$/,
      ),
    ).toBeVisible();
    await expect(tools.getByText(/自动重试至/)).toHaveCount(0);
  });

  test("模糊数量：真实份数只写在作者的工具条和名单的金色小字里", async ({
    page,
  }) => {
    await mockPanels(page, {
      who: author,
      activity: { quantity: { mode: "fuzzy", level: "low" } },
      payouts: summary(),
    });
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(tools.getByText("已领 23 / 50 份")).toBeVisible();
    await expect(tools.getByText("别人看不到这些数")).toBeVisible();
    // Not a bare "23": the 截止 time there can be 13:23.
    await expect(page.locator("[data-hb-part=hero]")).not.toContainText(
      /23\s*(\/|份|人)/,
    );
    const roster = await openRoster(page, /领取名单/);
    await expect(
      roster.getByRole("heading", { name: "领取名单", exact: true }),
    ).toBeVisible();
    await expect(
      roster.getByText(
        "已领 23 / 50 份，只有你能看到这个数。这是你发的红包，每个人下面会多显示付款状态，只有你能看到。",
      ),
    ).toBeVisible();
  });

  test("还没读到发放情况时：有人领过的先画灰条，正在开奖的还没有发放、什么都不画", async ({
    page,
  }) => {
    await mockPanels(page, { who: author });
    const never = (target: Page) =>
      target.route(`**/api/me/activities/${id}/payout-summary`, () => {});
    await never(page);
    await openApp(page, path);
    const bars = page.locator("[data-hb-part=author] .skeleton");
    await expect(bars).toBeVisible();
    const drawing = draw("waiting", 23);
    await mockPanels(page, {
      who: author,
      activity: {
        ...drawing,
        ...(drawing.draw
          ? { draw: { ...drawing.draw, state: "settling" as const } }
          : {}),
      },
    });
    await never(page);
    await openApp(page, path);
    await expect(
      page.locator("[data-hb-part=author]").getByText("付款记录"),
    ).toBeVisible();
    await expect(bars).toHaveCount(0);
  });

  test("付款的商户密钥没通过检查：红包页提示去更新，别的商户不算", async ({
    page,
  }) => {
    const merchants = (rejected: string, usageStatus: string) => ({
      items: [
        {
          id: rejected,
          label: "旧店",
          usageStatus,
          clientId: "client",
          version: 1,
          credentialVersion: 1,
          pausedReason: null,
          publicationEligibility: {
            allowed: false,
            reason: "MERCHANT_CREDENTIALS_REJECTED",
            credentialVersion: 1,
          },
          credentialVerification: { status: "rejected", reason: "invalid" },
        },
      ],
      nextCursor: null,
      currentMerchantId: null,
      canCreate: true,
      canSimulate: false,
    });
    let answer = merchants(merchantId, "legacy");
    await mockPanels(page, { who: author, payouts: summary() });
    await page.route("**/api/me/merchants**", (route) =>
      route.fulfill({ json: answer }),
    );
    await openApp(page, path);
    const tools = page.locator("[data-hb-part=author]");
    await expect(tools.getByText("商户密钥未通过检查")).toBeVisible();
    await expect(tools.getByRole("link", { name: "去更新" })).toHaveAttribute(
      "href",
      `/merchant/${merchantId}`,
    );
    answer = merchants("66666666-6666-4777-8888-999999999999", "current");
    await page.reload();
    await expect(tools.getByText("已发放 23 笔，共 261.44 LDC")).toBeVisible();
    await expect(tools.getByText("商户密钥未通过检查")).toHaveCount(0);
  });
});

test.describe("我的结果", () => {
  const registration = (
    status: RegistrationDetail["status"],
  ): RegistrationDetail => ({
    id: "registration-mine",
    activity: { id, title: "周末红包", status: "active" },
    registeredAt: at(4),
    status,
    drawAt: new Date(Date.now() + 3_600_000).toISOString(),
    claim: null,
  });

  test("限时开奖：报了名写几人报名、抽几人；没中写多少人里中了几个", async ({
    page,
  }) => {
    const result = page.locator("[data-hb-part=result]");
    await mockPanels(page, {
      who: viewer,
      registration: registration("registered"),
      activity: draw("waiting", 23),
    });
    await openApp(page, path);
    await expect(result.getByText("23 人报名，抽 5 人")).toBeVisible();
    await mockPanels(page, {
      who: viewer,
      registration: registration("registered"),
      activity: draw("waiting", 3),
    });
    await openApp(page, path);
    await expect(
      result.getByText("3 人报名，抽 5 人，现在人人都能中奖"),
    ).toBeVisible();
    await mockPanels(page, {
      who: viewer,
      registration: registration("not_won"),
      activity: draw("completed", 23),
    });
    await openApp(page, path);
    await expect(result.getByText("本次未中奖")).toBeVisible();
    await expect(result.getByText("23 人报名，5 人中奖")).toBeVisible();
  });

  test("Credit 站拒绝的付款：不说等红包作者处理", async ({ page }) => {
    await mockPanels(page, {
      who: viewer,
      own: 3,
      claim: {
        payment: {
          ...paid(3),
          status: "attention",
          reason: "self_payment",
          confirmedAt: null,
        },
      },
    });
    await openApp(page, path);
    await expect(
      page.getByText(
        "你的 Credit 账户就是这个红包的付款账户，不能付给自己，系统将在几分钟内终止本次奖励发放。",
      ),
    ).toBeVisible();
  });
});

test.describe("分享", () => {
  test("已经结束：说拿到链接能看到什么，小程序和口令的说明不再写能领", async ({
    page,
  }) => {
    await mockPanels(page, {
      who: author,
      passwords: ["周末口令2026"],
      activity: { status: "ended" },
      payouts: summary(),
    });
    await openApp(page, path);
    await page.locator("#share-button").click();
    const share = page.getByRole("dialog", { name: "分享红包" });
    await expect(
      share.getByText("红包已结束，拿到链接的人能看到结果和名单，不能再领了。"),
    ).toBeVisible();
    await expect(share.getByRole("button", { name: /^社区小程序/ })).toHaveText(
      "社区小程序嵌入帖子，显示结果和名单",
    );
    await expect(
      share.getByRole("button", { name: /^红包链接与口令/ }),
    ).toHaveText("红包链接与口令带上已经公开的口令");
    await expect(share.getByText("帖子里直接显示这个红包的结果")).toBeVisible();
    await expect(share.getByText("完", { exact: true })).toBeVisible();
  });
});
