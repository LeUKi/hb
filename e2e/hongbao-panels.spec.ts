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
    if (rest === "/place") {
      state.reads.place += 1;
      return route.fulfill({ json: options.place ?? {} });
    }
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
    const roster = await openRoster(page, /领取名单/);
    const own = roster.getByRole("region", { name: "你在名单里的位置" });
    await expect(own).toContainText("第91位");
    await expect(own).toContainText(viewer.displayName);
    await expect(own).toContainText("88.00");
    const list = roster.locator(".view-scroll");
    const row = roster
      .getByRole("listitem")
      .filter({ hasText: viewer.displayName });
    // 20 more each time the end nears.
    await expect(async () => {
      await list.evaluate((element) =>
        element.scrollTo(0, element.scrollHeight),
      );
      await expect(row).toBeAttached({ timeout: 300 });
    }).toPass();
    await expect(own).toHaveCount(0);
    expect(state.reads.place).toBe(1);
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
    const text = row.getByText(long, { exact: true });
    const cut = () =>
      text.evaluate((element) => element.scrollWidth > element.clientWidth);
    await expect(text).toBeVisible();
    expect(await cut()).toBe(true);
    await open.click();
    await expect(row.getByRole("button", { name: "收起口令" })).toBeVisible();
    expect(await cut()).toBe(false);
    await eye.click();
    await expect(row.getByRole("button", { name: /口令/ })).toHaveCount(0);
    await eye.click();
    await expect(open).toHaveAttribute("aria-expanded", "false");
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
    await mockPanels(page, { who: author, activity: draw("waiting", 23) });
    await openApp(page, path);
    const direct = await openRoster(page, /报名名单/);
    await expect(direct.getByText("领取者0")).toBeVisible();
    await expect(
      direct.getByText("这是你发的红包", { exact: false }),
    ).toHaveCount(0);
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
        "Credit 站拒绝了这笔付款，发放已暂停，系统不会自动重新发送。",
      ),
    ).toBeVisible();
  });
});
