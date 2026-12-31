import { expect, type Page, test } from "@playwright/test";
import type {
  AdminBalanceDay,
  AdminBalanceOverview,
  AdminLedgerCheck,
} from "../packages/contracts/src";
import { admin, author, hour, mockAdminBasics } from "./support/admin";
import { csrfToken, mockSession, openApp } from "./support/app";

// 网站管理 · 🐟额 (redesign/07 §10) against a mocked admin API: what is kept
// and where it is, 对账 read once, what waits for the 站长 and how it ends,
// and the four lists' search, 筛选 and links.

const other = {
  id: "user-2",
  username: "xiaoman",
  displayName: "小满",
  avatarUrl: null,
};
const DAY = 86_400_000;

const topupId = "aaaaaaaa-1111-4222-8333-000000000001";
const oldTopupId = "aaaaaaaa-1111-4222-8333-000000000009";
const secondTopupId = "aaaaaaaa-1111-4222-8333-000000000002";
const withdrawalId = "bbbbbbbb-1111-4222-8333-000000000001";
const secondWithdrawalId = "bbbbbbbb-1111-4222-8333-000000000002";
const transferId = "cccccccc-1111-4222-8333-000000000001";
const returnId = "cccccccc-1111-4222-8333-000000000002";

function topup(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    businessNo: `hb.lafi.sh_in_${id.replaceAll("-", "")}`,
    status: "credited",
    flag: null as string | null,
    debitMinor: 198_000,
    feeMinor: 23_760,
    creditMinor: 174_240,
    feePercent: 12,
    externalOrderId: "credit_1",
    createdAt: Date.now() - 2 * hour,
    creditedAt: Date.now() - 2 * hour,
    ...extra,
  };
}
const topupItem = (row: ReturnType<typeof topup>, user = author) => ({
  topup: row,
  user,
  lastCheckResult: "paid" as string | null,
});

function withdrawal(extra: Record<string, unknown> = {}) {
  return {
    withdrawal: {
      id: withdrawalId,
      businessNo: "hb.lafi.sh_out_1",
      status: "sending",
      wait: "funds",
      resumeAt: null,
      failure: null,
      debitMinor: 5_000,
      feeMinor: 600,
      creditMinor: 4_400,
      feePercent: 12,
      recipientUsername: other.username,
      externalOrderId: null,
      createdAt: Date.now() - hour,
      sentAt: null,
      failedAt: null,
      ...extra,
    },
    user: other,
    transferId: null as string | null,
    verified: null,
    recipientUserId: other.id,
    payment: { id: "payment-1", status: "waiting", reason: "funds" },
    // Whether the site sends it no more by itself, and may be ended.
    stuck: false,
    endable: false,
    // Whether the ones behind it go on without it.
    aside: false,
  };
}

/** One Credit refused after a send with no answer: 结束这笔转出. */
const refusedWithdrawal = (extra: Record<string, unknown> = {}) => ({
  ...withdrawal({ wait: "checking", ...extra }),
  stuck: true,
  endable: true,
});

const party = (person: typeof other, userId: string) => ({
  userId,
  username: person.username,
  displayName: person.displayName,
  avatarUrl: null,
});
const transfer = {
  id: transferId,
  from: party(author, "1001"),
  to: party(other, "1002"),
  fromUserId: author.id,
  toUserId: other.id,
  destination: "balance",
  amountMinor: 200,
  remark: "谢谢",
  apiKeyName: null,
  outTransferNo: null,
  status: "sent",
  withdrawalId: null,
  returnOf: null as string | null,
  createdAt: Date.now() - hour,
};
/** Part of it, back to the one who made it. */
const transferBack = {
  ...transfer,
  id: returnId,
  from: transfer.to,
  to: transfer.from,
  fromUserId: transfer.toUserId,
  toUserId: transfer.fromUserId,
  amountMinor: 150,
  remark: null,
  returnOf: transferId,
};

const move = (minor = 0, count = minor ? 1 : 0) => ({ count, minor });
const days: AdminBalanceDay[] = Array.from({ length: 30 }, (_, index) => ({
  day: Date.UTC(2026, 10, 1) - 8 * hour + index * DAY,
  topups: move(index === 29 ? 8_800 : 100),
  conversions: move(index === 29 ? 500 : 0),
  withdrawals: move(index === 28 ? 3_000 : 0),
  transfers: move(index === 29 ? 200 : 0),
  added: move(),
  deducted: move(),
}));

type Row = ReturnType<typeof topupItem>;
type Out = ReturnType<typeof withdrawal>;
type Release = { refusal: string; firstSentAt: number; readyAt: number };
type Released = { at: number; reason: string; username: string };

/** 🐟额's reads: `state` can be changed while the page is open. */
async function mockBalance(
  page: Page,
  options: {
    ledger?: AdminLedgerCheck;
    app?: AdminBalanceOverview["platformApp"];
  } = {},
) {
  await mockAdminBasics(page);
  await mockSession(page, admin);
  const flagged = topup(topupId, { flag: "reversed" });
  const state = {
    topups: [topupItem(flagged)] as Row[],
    /** The 转出 that needs a look. */
    stuck: true,
    waiting: { topups: 1, withdrawals: 1 },
    /** 处理好了 gets no answer. */
    settleFails: false,
    /** An adjustment is written, and its answer lost. */
    adjustLost: false,
    /** A 转入 read on its own waits for this. */
    rowHeld: null as Promise<void> | null,
    deducted: null as { amountMinor: number; createdAt: number } | null,
    checks: [] as unknown[],
    withdrawals: [withdrawal()] as Out[],
    release: null as Release | null,
    /** As many as may stand aside already: the one read here holds the line. */
    asideFull: false,
    /** A 转出 read on its own waits for this. */
    detailHeld: null as Promise<void> | null,
    released: null as Released | null,
    /** What 结束这笔转出 is answered: done, or the refusal; null: nothing. */
    ending: "done" as "done" | { code: string; message: string } | null,
    /** Its answer waits for this. */
    endingHeld: null as Promise<void> | null,
  };
  const reads: Record<string, URLSearchParams[]> = {};
  const writes: { path: string; body: unknown; csrf?: string }[] = [];
  const waiting = () => ({
    attention: state.waiting,
    sending: { count: 1, minor: 5_000 },
    paying: { count: 2, minor: 1_000 },
  });
  await page.route(
    (url) => url.pathname.startsWith("/api/admin/balance/"),
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname.slice("/api/admin/balance/".length);
      if (request.method() === "POST") {
        writes.push({
          path,
          body: request.postDataJSON(),
          csrf: request.headers()["x-csrf-token"],
        });
        if (path.endsWith("/settle")) {
          if (state.settleFails) return route.abort();
          state.waiting = { ...state.waiting, topups: 0 };
          state.topups = state.topups.map((item) => ({
            ...item,
            topup: { ...item.topup, flag: null },
          }));
          return route.fulfill({ json: { topup: state.topups[0]?.topup } });
        }
        if (path.endsWith("/release")) {
          await state.endingHeld;
          if (state.ending === null) return route.abort();
          if (state.ending !== "done")
            return route.fulfill({
              status: 409,
              json: { error: state.ending },
            });
          const at = Date.now();
          state.stuck = false;
          state.waiting = { ...state.waiting, withdrawals: 0 };
          state.withdrawals = [
            withdrawal({
              status: "failed",
              wait: null,
              failure:
                state.release?.refusal === "http"
                  ? null
                  : state.release?.refusal,
              failedAt: at,
            }),
          ];
          state.release = null;
          state.released = {
            at,
            reason: request.postDataJSON().reason,
            username: admin.username,
          };
          return route.fulfill({ json: state.withdrawals[0] });
        }
        if (path === "invite-links")
          return route.fulfill({
            json: { url: "https://hb.lafi.sh/balance/invite/link-2" },
          });
        if (path.endsWith("/adjustments")) {
          state.deducted = { amountMinor: 174_240, createdAt: Date.now() };
          if (state.adjustLost) return route.abort();
          return route.fulfill({
            json: {
              adjustment: { id: "adjustment-1" },
              account: { availableMinor: -5_800, lockedMinor: 0 },
            },
          });
        }
        return route.fulfill({ json: { topup: state.topups[0]?.topup } });
      }
      reads[path] = [...(reads[path] ?? []), url.searchParams];
      const page = <T>(items: T[], total = items.length) =>
        route.fulfill({ json: { items, nextCursor: null, total } });
      if (path === "overview")
        return route.fulfill({
          json: {
            heldMinor: 120_000,
            availableMinor: 95_000,
            hongbaoMinor: 20_000,
            ownerMinor: 30_000,
            negative: { count: 3, minor: -4_200 },
            recentTopupMinor: 11_700,
            platformApp:
              options.app === undefined ? { status: "passed" } : options.app,
            ...waiting(),
          } satisfies AdminBalanceOverview,
        });
      if (path === "waiting") return route.fulfill({ json: waiting() });
      if (path === "flow") return route.fulfill({ json: { days } });
      if (path === "ledger-check")
        return route.fulfill({
          json:
            options.ledger ??
            ({
              checkedAt: Date.now(),
              count: 0,
              parts: [],
            } satisfies AdminLedgerCheck),
        });
      if (path === "attention")
        return page([
          ...state.topups
            .filter((item) => item.topup.flag)
            .map((item) => ({
              type: "topup",
              id: item.topup.id,
              createdAt: item.topup.createdAt,
              ...item,
            })),
          ...(state.stuck ? state.withdrawals : []).map((item) => ({
            type: "withdrawal",
            id: item.withdrawal.id,
            createdAt: Date.now() - hour,
            ...item,
          })),
        ]);
      if (path === "topups") {
        const id = url.searchParams.get("id");
        if (id) await state.rowHeld;
        if (id === oldTopupId)
          return page([topupItem(topup(oldTopupId), other)]);
        if (id) return page(state.topups.filter((row) => row.topup.id === id));
        if (url.searchParams.get("q") === "没有这个人") return page([]);
        return page(state.topups, 41);
      }
      if (path.startsWith("topups/")) {
        const old = path.endsWith(oldTopupId);
        return route.fulfill({
          json: {
            ...(old
              ? topupItem(topup(oldTopupId), other)
              : (state.topups.find((row) => path.endsWith(row.topup.id)) ??
                state.topups[0])),
            member: null,
            clientId: "platform-app",
            credentialVersion: 1,
            deducted: old ? null : state.deducted,
            creditedByAdmin: null,
            checks: state.checks,
          },
        });
      }
      if (path === "withdrawals") {
        const id = url.searchParams.get("id");
        return page(
          id
            ? state.withdrawals.filter((row) => row.withdrawal.id === id)
            : state.withdrawals,
        );
      }
      if (path.startsWith("withdrawals/")) {
        await state.detailHeld;
        return route.fulfill({
          json: {
            ...(state.withdrawals.find((row) =>
              path.endsWith(row.withdrawal.id),
            ) ?? state.withdrawals[0]),
            recipientId: "1002",
            clientId: "platform-app",
            attempts: [],
            asideFull: state.asideFull,
            release: state.release,
            released: state.released,
          },
        });
      }
      if (path === "transfers") {
        const id = url.searchParams.get("id");
        return page(
          [transferBack, transfer].filter((row) => !id || row.id === id),
        );
      }
      if (path === "adjustments")
        return page([
          {
            id: "adjustment-0",
            direction: "deduct",
            amountMinor: 300,
            reason: "重复到账",
            createdAt: Date.now() - DAY,
            user: other,
            actorDisplayName: "测试管理员",
          },
        ]);
      if (path === "members")
        return route.fulfill({
          json: {
            items: [
              {
                id: other.id,
                user: other,
                invitedBy: author,
                viaLink: true,
                since: Date.now() - DAY,
                availableMinor: 3_000,
                invitedCount: 2,
              },
            ],
            total: 1,
            nextCursor: null,
          },
        });
      if (path === "invite-links")
        return page([
          {
            id: "link-1",
            inviter: author,
            maxUses: 10,
            useCount: 1,
            status: "active",
            note: null,
            createdAt: Date.now() - 2 * DAY,
            expiresAt: null,
            stoppedAt: null,
            stoppedBy: null,
          },
        ]);
      if (path.startsWith("users/"))
        return route.fulfill({
          json: {
            account: {
              availableMinor: 3_000,
              lockedMinor: 0,
              withdrawingMinor: 0,
              unclaimedMinor: 0,
            },
            member: null,
            apiKeys: [],
            invitedCount: 0,
            items: [],
            nextCursor: null,
          },
        });
      return route.fallback();
    },
  );
  return {
    state,
    reads,
    writes,
    /** Reads of a path so far. The dev server's
     * StrictMode asks each twice as the page opens. */
    count: (path: string) => reads[path]?.length ?? 0,
  };
}

test("总览：替大家存着的🐟在哪，30 天进出，对账只在打开和刷新时读", async ({
  page,
}) => {
  const { count } = await mockBalance(page);
  await openApp(page, "/admin/balance");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "替大家存着" })).toBeVisible();
  await expect(main.getByText("1,200.00").first()).toBeVisible();
  await expect(main.getByText("其中你自己的 300.00 🐟")).toBeVisible();
  // Two to handle: the list is what one came for, the rest a press away.
  await expect(main.getByText(/账目都对得上/)).toHaveCount(0);
  await main.getByRole("button", { name: "展开" }).click();
  // The three parts are the whole.
  for (const [label, amount] of [
    ["可用", "950.00"],
    ["在红包里", "200.00"],
    ["转出中 1 笔", "50.00"],
  ] as const)
    await expect(
      main.locator("dl > div").filter({ hasText: label }).first(),
    ).toContainText(amount);
  await expect(main.getByText("2 笔转入正等付款")).toBeVisible();
  await expect(main.getByText(/账目都对得上/)).toBeVisible();
  await expect(
    main.getByRole("link", { name: /3 人的可用是负数/ }),
  ).toHaveAttribute("href", "/admin/users?fish=negative");
  // 88 + 29 × 1 + 5 in, 30 out.
  await expect(main.getByText("122.00")).toBeVisible();
  await expect(main.getByText("30.00", { exact: false }).first()).toBeVisible();
  const chart = main.getByRole("slider", { name: /每天转入多少/ });
  await chart.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(chart).toHaveAttribute(
    "aria-valuetext",
    /转入 1 笔，88\.00 🐟；奖励转入 1 笔，5\.00 🐟/,
  );
  await expect(main.getByText(/站内转账 1 笔，2\.00 🐟/)).toBeVisible();

  const [ledger, flow] = [count("ledger-check"), count("flow")];
  await page.getByRole("button", { name: "刷新" }).click();
  await expect.poll(() => count("ledger-check")).toBe(ledger + 1);
  await expect.poll(() => count("flow")).toBe(flow + 1);
});

test("每 30 秒只读要处理的有几笔，变了才把列表和总数读一遍", async ({
  page,
}) => {
  await page.clock.install();
  const { state, count } = await mockBalance(page);
  await openApp(page, "/admin/balance");
  const tab = page.getByRole("button", { name: /^要处理/ });
  await expect(tab).toContainText("2");
  await expect(page.getByRole("button", { name: /林间/ })).toBeVisible();
  const paths = ["overview", "attention", "ledger-check", "flow"];
  const opened = paths.map(count);
  await page.clock.runFor(31_000);
  await expect.poll(() => count("waiting")).toBeGreaterThan(0);
  expect(paths.map(count)).toEqual(opened);
  state.waiting = { topups: 0, withdrawals: 1 };
  await page.clock.runFor(31_000);
  await expect(tab).toContainText("1");
  // 对账 goes through the whole ledger: never on the timer.
  await expect
    .poll(() => paths.map(count).map((now, at) => now - (opened[at] ?? 0)))
    .toEqual([1, 1, 0, 0]);
});

test("没有要处理的：总览打开就是全的，能收起；列表空着时右边不留空框", async ({
  page,
}) => {
  const { state } = await mockBalance(page);
  state.topups = [];
  state.stuck = false;
  state.waiting = { topups: 0, withdrawals: 0 };
  await openApp(page, "/admin/balance");
  const main = page.getByRole("main");
  await expect(main.getByText(/账目都对得上/)).toBeVisible();
  await expect(main.getByText("没有要处理的", { exact: true })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "详情" })).toHaveCount(
    0,
  );
  await main.getByRole("button", { name: "收起" }).click();
  await expect(main.getByText(/账目都对得上/)).toHaveCount(0);
  await expect(main.getByText("1,200.00").first()).toBeVisible();
});

test("账目对不上：说是哪几处，能点过去；平台应用没通过检查时说清楚", async ({
  page,
}) => {
  await mockBalance(page, {
    app: { status: "rejected" },
    ledger: {
      checkedAt: Date.now(),
      count: 1_203,
      parts: [
        {
          kind: "hongbao",
          count: 1_202,
          items: [{ id: "activity-1", label: "周末红包" }],
        },
        {
          kind: "account",
          count: 1,
          items: [{ id: author.id, label: "@linjian" }],
        },
      ],
    },
  });
  await openApp(page, "/admin/balance");
  await expect(
    page.getByText("账目有 1,203 处对不上", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("🐟额红包 1,202 处：")).toBeVisible();
  await expect(page.getByRole("link", { name: "周末红包" })).toHaveAttribute(
    "href",
    "/admin/activities?id=activity-1",
  );
  await expect(page.getByRole("link", { name: "@linjian" })).toHaveAttribute(
    "href",
    `/admin/users?id=${author.id}`,
  );
  await expect(page.getByText("Credit 站拒绝了平台应用的密钥")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "去设置" }).first(),
  ).toHaveAttribute("href", "/admin/settings?part=app");
});

test("要处理：退了款的转入可以扣回，扣回以后就不再列着", async ({ page }) => {
  const { writes } = await mockBalance(page);
  await openApp(page, "/admin/balance");
  const row = page.getByRole("button", { name: /林间/ });
  await expect(row).toContainText("Credit 站不再说已付款");
  await expect(page.getByRole("button", { name: /小满/ })).toContainText(
    "平台应用余额不足，要补",
  );
  await row.click();
  const pane = page.getByRole("complementary", { name: "详情" });
  await expect(pane.getByRole("link", { name: /林间/ })).toHaveAttribute(
    "href",
    `/admin/users?id=${author.id}`,
  );
  await pane.getByRole("button", { name: "扣回 1,742.40 🐟" }).click();
  const adjust = page.getByRole("dialog", { name: "调整🐟额" });
  await expect(adjust.getByLabel("数量")).toHaveValue("1742.40");
  await expect(adjust.getByLabel("原因")).toHaveValue(
    "转入 …000001 在 Credit 站退款了，扣回",
  );
  await expect(adjust.getByText(/可用 30\.00 →/)).toContainText("−1,712.40");
  await expect(adjust.getByText(/扣完以后可用会变成负数/)).toBeVisible();
  await adjust.getByRole("button", { name: "扣回" }).last().click();
  await expect(adjust).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await expect
    .poll(() => writes.map((write) => write.path))
    .toEqual([`users/${author.id}/adjustments`, `topups/${topupId}/settle`]);
  expect(writes[0]?.body).toMatchObject({
    direction: "deduct",
    amount: "1742.40",
  });
  expect(writes[1]).toMatchObject({
    body: { trouble: "reversed" },
    csrf: csrfToken,
  });
  await expect(page.getByRole("button", { name: /^要处理/ })).toContainText(
    "1",
  );
});

test("要处理：核对过没有问题，点“处理好了”就清掉", async ({ page }) => {
  const { writes } = await mockBalance(page);
  await openApp(page, `/admin/balance?id=${topupId}`);
  const pane = page.getByRole("complementary", { name: "详情" });
  await pane.getByRole("button", { name: "处理好了" }).click();
  const confirm = page.getByRole("dialog", { name: "这笔处理好了？" });
  await confirm.getByRole("button", { name: "返回" }).click();
  await expect(confirm).toHaveCount(0);
  expect(writes).toHaveLength(0);
  await pane.getByRole("button", { name: "处理好了" }).click();
  await confirm.getByRole("button", { name: "处理好了" }).click();
  await expect(confirm).toHaveCount(0);
  expect(writes).toHaveLength(1);
  await expect(page.getByRole("button", { name: /林间/ })).toHaveCount(0);
});

test("要处理：扣回记下以后按钮马上没有，标为处理好了没成也不再给", async ({
  page,
}) => {
  const { state, writes } = await mockBalance(page);
  state.settleFails = true;
  await openApp(page, "/admin/balance");
  await page.getByRole("button", { name: /林间/ }).click();
  const pane = page.getByRole("complementary", { name: "详情" });
  await pane.getByRole("button", { name: "扣回 1,742.40 🐟" }).click();
  const adjust = page.getByRole("dialog", { name: "调整🐟额" });
  await adjust.getByRole("button", { name: "扣回" }).last().click();
  await expect(adjust).toHaveCount(0);
  await expect(pane.getByRole("button", { name: /^扣回/ })).toHaveCount(0);
  await expect(pane.getByText(/已经在 .* 扣回 1,742\.40 🐟/)).toBeVisible();
  expect(
    writes.filter((write) => write.path.endsWith("/adjustments")),
  ).toHaveLength(1);
  // 处理好了 is still there for it.
  await expect(pane.getByRole("button", { name: "处理好了" })).toBeVisible();
});

test("要处理：扣回没收到结果、其实记上了，详情读到以后不再给扣回", async ({
  page,
}) => {
  const { state } = await mockBalance(page);
  state.adjustLost = true;
  await openApp(page, `/admin/balance?id=${topupId}`);
  const pane = page.getByRole("complementary", { name: "详情" });
  await pane.getByRole("button", { name: "扣回 1,742.40 🐟" }).click();
  const adjust = page.getByRole("dialog", { name: "调整🐟额" });
  await adjust.getByRole("button", { name: "扣回" }).last().click();
  await expect(adjust.getByText(/没有收到结果/)).toBeVisible();
  await adjust.getByRole("button", { name: "返回" }).click();
  await expect(adjust).toHaveCount(0);
  await expect(pane.getByRole("button", { name: /^扣回/ })).toHaveCount(0);
  await expect(pane.getByText(/已经在 .* 扣回 1,742\.40 🐟/)).toBeVisible();
});

test("要处理：在扣回的弹窗里改成补加，这笔不算处理好了", async ({ page }) => {
  const { writes } = await mockBalance(page);
  await openApp(page, `/admin/balance?id=${topupId}`);
  const pane = page.getByRole("complementary", { name: "详情" });
  await pane.getByRole("button", { name: "扣回 1,742.40 🐟" }).click();
  const adjust = page.getByRole("dialog", { name: "调整🐟额" });
  await adjust.getByRole("button", { name: /^补加/ }).first().click();
  await adjust.getByLabel("原因").fill("弄错了，补回去");
  await adjust.getByRole("button", { name: "补加", exact: true }).click();
  await expect(adjust).toHaveCount(0);
  await expect(page.getByRole("button", { name: /林间/ })).toBeVisible();
  expect(writes.map((write) => write.path)).toEqual([
    `users/${author.id}/adjustments`,
  ]);
});

test("要处理：查不到结果的转出，写了原因也勾了才能结束，🐟退回去", async ({
  page,
}) => {
  const { state, count, writes } = await mockBalance(page);
  state.topups = [];
  state.withdrawals = [{ ...refusedWithdrawal(), aside: true }];
  state.release = {
    refusal: "recipient",
    firstSentAt: Date.now() - 2 * hour,
    readyAt: Date.now() - 60_000,
  };
  await openApp(page, "/admin/balance");
  const row = page.getByRole("button", { name: /小满/ });
  await expect(row).toContainText("发不出去，要你来结束");
  await expect(row).not.toContainText("正在查");
  await row.click();
  const detail = page.getByRole("complementary", { name: "详情" });
  await expect(
    detail.getByText(
      "第一次发送没有收到结果，后来 Credit 站拒绝了：Credit 站里找不到这个账户（没登录过 Credit 站，或者改过用户名）。本站一直查不到这笔订单，🐟还锁着，后面的转出不用等它。",
    ),
  ).toBeVisible();
  await expect(detail.getByText(/不用处理/)).toHaveCount(0);
  await detail.getByRole("button", { name: "结束这笔转出" }).click();

  const dialog = page.getByRole("dialog", { name: "结束这笔转出？" });
  await expect(
    dialog.getByText(
      "50.00 🐟会退回 @xiaoman 的🐟额，这笔转出不会再发，也不能撤销。",
    ),
  ).toBeVisible();
  await expect(dialog.getByText(/结束以后就等于付了两次/)).toBeVisible();
  // What to look for there: it is searched by user.
  await expect(dialog.getByText("xiaoman", { exact: true })).toBeVisible();
  await expect(dialog.getByText("44.00 LDC")).toBeVisible();
  await expect(dialog.getByText("第一次发送")).toBeVisible();
  const end = dialog.getByRole("button", { name: "结束并退回🐟" });
  const tick = dialog.getByRole("checkbox", {
    name: "我在 Credit 站查过，没有这笔订单",
  });
  const reason = dialog.getByLabel("原因");
  const sent = () => writes.filter(({ path }) => path.endsWith("/release"));

  // Neither, then one of the two, then the other: nothing leaves.
  await expect(end).toHaveAttribute("aria-disabled", "true");
  await end.click({ force: true });
  await expect(dialog.getByText("写一下结束的原因").first()).toBeVisible();
  await expect(
    dialog.getByText("先去 Credit 站查一下有没有这笔订单"),
  ).toBeVisible();
  await tick.check();
  await expect(end).toHaveAttribute("aria-disabled", "true");
  await end.click({ force: true });
  await tick.uncheck();
  await reason.fill("后台没有这笔订单");
  await expect(end).toHaveAttribute("aria-disabled", "true");
  await end.click({ force: true });
  await tick.check();
  await reason.fill("长".repeat(201));
  await expect(dialog.getByText("原因最多 200 个字").first()).toBeVisible();
  await end.click({ force: true });
  expect(sent()).toEqual([]);

  await reason.fill(" 后台没有这笔订单 ");
  await expect(end).not.toHaveAttribute("aria-disabled", "true");
  let answer = () => {};
  state.endingHeld = new Promise((done) => {
    answer = done;
  });
  await end.dblclick();
  await expect(
    dialog.getByRole("button", { name: "正在查单…" }),
  ).toHaveAttribute("aria-disabled", "true");
  const listed = count("attention");
  answer();
  await expect(dialog).toHaveCount(0);
  expect(sent()).toEqual([
    {
      path: `withdrawals/${withdrawalId}/release`,
      body: { reason: "后台没有这笔订单", checked: true },
      csrf: csrfToken,
    },
  ]);
  await expect.poll(() => count("attention")).toBeGreaterThan(listed);
  await expect(row).toHaveCount(0);
  await expect(detail.getByText(/🐟 已退回/)).toBeVisible();
  await expect(
    detail.getByText(/\d\d:\d\d:\d\d 由 @admin 结束，原因：后台没有这笔订单$/),
  ).toBeVisible();
  await expect(
    detail.getByRole("button", { name: "结束这笔转出" }),
  ).toHaveCount(0);
});

test("结束转出：没成就说为什么，写的还在；查到了订单，提示不会跟着没有", async ({
  page,
}) => {
  const { state } = await mockBalance(page);
  state.withdrawals = [refusedWithdrawal()];
  state.asideFull = true;
  state.release = {
    refusal: "http",
    firstSentAt: Date.now() - 2 * hour,
    readyAt: Date.now() - 60_000,
  };
  await openApp(page, `/admin/balance?status=withdrawals&id=${withdrawalId}`);
  const detail = page.getByRole("complementary", { name: "详情" });
  // Refused in words the site cannot read, and the fourth of its kind: the
  // ones behind it wait.
  await expect(
    detail.getByText(
      "Credit 站拒绝了，但它说的话本站看不懂。本站一直查不到这笔订单，🐟还锁着，后面的转出也都在等它。已经有 3 笔结果不明的转出在查，再多一笔就先停下。其中一笔有了结果，或者被你结束了，后面的就会接着发。",
    ),
  ).toBeVisible();
  await detail.getByRole("button", { name: "结束这笔转出" }).click();
  const dialog = page.getByRole("dialog", { name: "结束这笔转出？" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByLabel("原因").fill("后台没有这笔订单");
  const end = dialog.getByRole("button", { name: "结束并退回🐟" });

  state.ending = null;
  await end.click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "结束没有完成：网络或服务出了问题，结果还没确认。可以再试一次。",
  );
  await expect(dialog.getByLabel("原因")).toHaveValue("后台没有这笔订单");

  state.ending = {
    code: "WITHDRAWAL_ORDER_FOUND",
    message: "刚查到了这笔订单，不能结束。",
  };
  state.withdrawals = [
    withdrawal({ status: "sent", wait: null, sentAt: Date.now() }),
  ];
  state.release = null;
  await end.click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "刚查到了这笔订单，不能结束。",
  );
  // The page under it has the new state; what was said stays until read.
  await expect(detail.getByText("发放时间")).toBeVisible();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "返回" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    detail.getByRole("button", { name: "结束这笔转出" }),
  ).toHaveCount(0);
});

test("结束转出：离上次发送不满一小时先按不了，到点自己能按；看不懂的回复没有按钮", async ({
  page,
}) => {
  await page.clock.install();
  const { state } = await mockBalance(page);
  state.withdrawals = [
    refusedWithdrawal(),
    {
      ...refusedWithdrawal({ id: secondWithdrawalId }),
      endable: false,
      aside: true,
    },
  ];
  state.release = {
    refusal: "recipient",
    firstSentAt: Date.now() - 2 * hour,
    readyAt: Date.now() + 5_000,
  };
  await openApp(page, `/admin/balance?status=withdrawals&id=${withdrawalId}`);
  const detail = page.getByRole("complementary", { name: "详情" });
  const button = detail.getByRole("button", { name: "结束这笔转出" });
  await expect(button).toBeDisabled();
  const early = detail.getByText(
    /^离上次发送满一小时才能结束，(明天 )?\d\d:\d\d 以后再来。$/,
  );
  await expect(early).toBeVisible();
  await page.clock.runFor(7_000);
  await expect(button).toBeEnabled();
  await expect(early).toHaveCount(0);

  // One whose answer the site cannot read: said, with nothing to press.
  state.release = null;
  await page.getByRole("button", { name: /发不出去，要你去查/ }).click();
  await expect(
    detail.getByText(
      "Credit 站的回复本站看不懂，本站不会自己再发，后面的转出不用等它。去 Credit 站后台查收款人的订单，对照时间和到账数量。",
    ),
  ).toBeVisible();
  await expect(button).toHaveCount(0);
});

test("结束转出：满一小时以后先重读了详情、秒还没走到，按钮也能按", async ({
  page,
}) => {
  await page.clock.install();
  const { state, count } = await mockBalance(page);
  state.withdrawals = [refusedWithdrawal()];
  state.release = {
    refusal: "recipient",
    firstSentAt: Date.now() - 2 * hour,
    readyAt: Date.now() + hour,
  };
  await openApp(page, `/admin/balance?status=withdrawals&id=${withdrawalId}`);
  const detail = page.getByRole("complementary", { name: "详情" });
  const button = detail.getByRole("button", { name: "结束这笔转出" });
  const early = detail.getByText(/^离上次发送满一小时才能结束/);
  await expect(button).toBeDisabled();
  await expect(early).toBeVisible();

  // From here time goes only as told, the button's second beginning now.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 2_000);
  const path = `withdrawals/${withdrawalId}`;
  const reads = count(path);
  let answer = () => {};
  state.detailHeld = new Promise((done) => {
    answer = done;
  });
  // The detail's own read goes out, and is answered half a second after the
  // last tick, the hour over in between.
  await page.clock.runFor(9_500);
  await expect.poll(() => count(path)).toBeGreaterThan(reads);
  state.withdrawals = [refusedWithdrawal({ businessNo: "hb.lafi.sh_out_2" })];
  await page.clock.setSystemTime(state.release.readyAt + 50);
  answer();
  await expect(async () => {
    await page.clock.runFor(10);
    await expect(detail.getByText("hb.lafi.sh_out_2")).toBeVisible({
      timeout: 200,
    });
  }).toPass();
  await expect(button).toBeEnabled();
  await expect(early).toHaveCount(0);
});

test("手机上：结束转出填了一半换看另一笔，不会带过去", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { state } = await mockBalance(page);
  state.withdrawals = [
    refusedWithdrawal(),
    refusedWithdrawal({
      id: secondWithdrawalId,
      businessNo: "hb.lafi.sh_out_2",
      creditMinor: 8_800,
      createdAt: Date.now() - 2 * hour,
    }),
  ];
  state.release = {
    refusal: "recipient",
    firstSentAt: Date.now() - 2 * hour,
    readyAt: Date.now() - 60_000,
  };
  await openApp(page, "/admin/balance?status=withdrawals");
  const rows = page
    .getByRole("main")
    .getByRole("button", { name: /小满/, includeHidden: true });
  await rows.first().click();
  const detail = page.getByRole("dialog", { name: "转出详情" });
  await detail.getByRole("button", { name: "结束这笔转出" }).click();
  const dialog = page.getByRole("dialog", { name: "结束这笔转出？" });
  await dialog.getByRole("checkbox").check();
  await dialog.getByLabel("原因").fill("第一笔查过了");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await rows.last().dispatchEvent("click");
  await expect(detail.getByText("hb.lafi.sh_out_2")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await detail.getByRole("button", { name: "结束这笔转出" }).click();
  await expect(dialog.getByText("88.00 LDC")).toBeVisible();
  await expect(dialog.getByRole("checkbox")).not.toBeChecked();
  await expect(dialog.getByLabel("原因")).toHaveValue("");
});

test("从用户那边点过来：清空搜索还在转入里，不跳回要处理", async ({ page }) => {
  await mockBalance(page);
  await openApp(page, `/admin/balance?q=${author.username}`);
  const box = page.getByRole("searchbox", { name: "搜索转入" });
  await expect(box).toHaveValue(author.username);
  await box.fill("");
  await expect(page).not.toHaveURL(/q=/);
  await expect(page).toHaveURL(/status=all/);
  await expect(box).toBeVisible();
});

test("转入：搜索和筛选写进地址，由服务端做，总数一样；不在列表里的一笔也能打开", async ({
  page,
}) => {
  const { reads } = await mockBalance(page);
  // 用户's link: a name alone is looked for in 转入.
  await openApp(page, `/admin/balance?q=${author.username}`);
  const box = page.getByRole("searchbox", { name: "搜索转入" });
  await expect(box).toHaveValue(author.username);
  expect(reads.topups?.at(-1)?.get("q")).toBe(author.username);
  await expect(page.getByText("41 笔", { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "筛选", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "筛选转入" });
  await dialog.getByRole("button", { name: "已到账" }).click();
  await dialog.getByRole("button", { name: "只看要处理的" }).click();
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await expect(page).toHaveURL(/state=credited/);
  await expect(page).toHaveURL(/anomaly=attention/);
  expect(Object.fromEntries(reads.topups?.at(-1) ?? [])).toEqual({
    q: author.username,
    state: "credited",
    anomaly: "attention",
  });
  await box.fill("没有这个人");
  await expect(page.getByText("没有符合条件的转入")).toBeVisible();
  // Nothing listed, nothing beside it; × empties the box and stays in it.
  const pane = page.getByRole("complementary", { name: "详情" });
  await expect(pane).toHaveCount(0);
  await page.getByRole("button", { name: "清除搜索" }).click();
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  await expect(pane).toBeVisible();
  await box.fill("没有这个人");
  await expect(page).toHaveURL(/q=/);

  // Another list keeps who is looked for, not this one's filters.
  await page.getByRole("button", { name: "转出", exact: true }).click();
  await expect(page.getByRole("searchbox", { name: "搜索转出" })).toHaveValue(
    "没有这个人",
  );
  await expect(page).not.toHaveURL(/state=/);

  await openApp(page, `/admin/balance?status=all&id=${oldTopupId}`);
  await expect(
    page
      .getByRole("complementary", { name: "详情" })
      .getByRole("link", { name: /小满/ }),
  ).toBeVisible();
});

test("转账两边、转出的收款人和调整的人都能点过去", async ({ page }) => {
  await mockBalance(page);
  await openApp(page, `/admin/balance?status=transfers&id=${transferId}`);
  const pane = page.getByRole("complementary", { name: "详情" });
  await expect(pane.getByRole("link", { name: /林间/ })).toHaveAttribute(
    "href",
    `/admin/users?id=${author.id}`,
  );
  await expect(pane.getByRole("link", { name: /小满/ })).toHaveAttribute(
    "href",
    `/admin/users?id=${other.id}`,
  );
  await page.getByRole("button", { name: "转出", exact: true }).click();
  await page.getByRole("button", { name: /小满/ }).click();
  await expect(
    pane.getByRole("link", { name: "@xiaoman", exact: true }),
  ).toHaveAttribute("href", `/admin/users?id=${other.id}`);
  await expect(pane.getByRole("link", { name: "在付款里看" })).toHaveAttribute(
    "href",
    "/admin/payments?id=payment-1",
  );
  await page.getByRole("button", { name: "调整", exact: true }).click();
  await page.getByRole("button", { name: /重复到账/ }).click();
  await expect(pane.getByRole("link", { name: /小满/ })).toBeVisible();
  await expect(pane.getByText("−3.00")).toBeVisible();
});

test("转出：真实付款停着的时候写着停着，点得到概览", async ({ page }) => {
  const { state } = await mockBalance(page);
  state.withdrawals = [withdrawal({ wait: "paused" })];
  await openApp(page, "/admin/balance?status=withdrawals");
  const row = page.getByRole("button", { name: /小满/ });
  await expect(row).toContainText("真实付款停着，恢复后会自己继续");
  await row.click();
  const pane = page.getByRole("complementary", { name: "详情" });
  await expect(pane.getByText("里写着怎么恢复。")).toBeVisible();
  await expect(
    pane.getByRole("link", { name: "概览", exact: true }),
  ).toHaveAttribute("href", "/admin");
});

test("转账：退回的写着是退回，点得到原来那一笔", async ({ page }) => {
  await mockBalance(page);
  await openApp(page, "/admin/balance?status=transfers");
  const main = page.getByRole("main");
  await expect(main.getByText(/^退回 · /)).toHaveCount(1);
  await main.getByRole("button", { name: /退回 · / }).click();
  const pane = page.getByRole("complementary", { name: "详情" });
  await expect(pane.getByText("1.50")).toBeVisible();
  await pane.getByRole("link", { name: transferId }).click();
  await expect(pane.getByText("2.00")).toBeVisible();
  await expect(pane.getByText("原来的转账")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("id")).toBe(transferId);
});

test("开通的人：能搜，也能只看一条通用链接带来的人", async ({ page }) => {
  const { reads } = await mockBalance(page);
  await openApp(page, "/admin/balance");
  await page.getByRole("button", { name: "邀请", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "邀请" });
  await dialog.getByRole("searchbox").fill("小满");
  await expect.poll(() => reads.members?.at(-1)?.get("q")).toBe("小满");
  await dialog.getByRole("button", { name: "通用链接", exact: true }).click();
  await dialog.getByRole("button", { name: "看谁接受了" }).click();
  await expect.poll(() => reads.members?.at(-1)?.get("invite")).toBe("link-1");
  const chip = dialog.getByRole("button", { name: "清除这个筛选" });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toHaveCount(0);
});

test("通用链接：最多几个人用，带千位分隔的照常认，发出去的不带", async ({
  page,
}) => {
  const { writes } = await mockBalance(page);
  await openApp(page, "/admin/balance");
  await page.getByRole("button", { name: "邀请", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "邀请" });
  await dialog.getByRole("button", { name: "通用链接", exact: true }).click();
  await expect(dialog.getByText("1–1,000 人，不填不限")).toBeVisible();
  const most = dialog.getByLabel("最多几个人用");
  await most.fill("1,001");
  await expect(dialog.getByText("填 1–1,000 之间的整数")).toBeVisible();
  await most.fill("1,000");
  await dialog.getByRole("button", { name: "生成链接" }).click();
  await expect(dialog.getByText(/通用链接（最多 1,000 人，/)).toBeVisible();
  expect(writes[0]).toMatchObject({
    path: "invite-links",
    body: { maxUses: 1000 },
  });
});

test("手机上：一屏不横向溢出，详情是弹窗", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockBalance(page);
  await openApp(page, "/admin/balance");
  await page.getByRole("button", { name: /林间/ }).click();
  const dialog = page.getByRole("dialog", { name: "转入详情" });
  await expect(dialog.getByRole("button", { name: "处理好了" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("手机上：点了处理好了，详情一直开着，不会关一下再打开", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { state, count } = await mockBalance(page);
  await openApp(page, "/admin/balance");
  await page.getByRole("button", { name: /林间/ }).click();
  const dialog = page.getByRole("dialog", { name: "转入详情" });
  let release = () => {};
  state.rowHeld = new Promise((done) => {
    release = done;
  });
  const alone = count("topups");
  await dialog.getByRole("button", { name: "处理好了" }).click();
  await page
    .getByRole("dialog", { name: "这笔处理好了？" })
    .getByRole("button", { name: "处理好了" })
    .click();
  // Off the list, and not read on its own yet: past the time a closing
  // dialog takes, this one is still there.
  await expect.poll(() => count("topups")).toBeGreaterThan(alone);
  await page.waitForTimeout(500);
  await expect(dialog.getByText("本站业务号")).toBeVisible();
  release();
  await expect(dialog.getByRole("button", { name: "处理好了" })).toHaveCount(0);
  await expect(dialog.getByText("本站业务号")).toBeVisible();
});

test("手机上：马上换看另一笔转入，上一笔填的原因不会带过去", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { state } = await mockBalance(page);
  const pending = { status: "pending", creditedAt: null };
  state.topups = [
    topupItem(topup(topupId, pending)),
    topupItem(topup(secondTopupId, pending), other),
  ];
  await openApp(page, "/admin/balance?status=all");
  await page.getByRole("button", { name: /林间/ }).click();
  const dialog = page.getByRole("dialog", { name: "转入详情" });
  await dialog.getByRole("button", { name: "确认到账" }).click();
  const confirm = page.getByRole("dialog", { name: "确认到账" });
  await confirm.getByLabel("原因").fill("林间的这笔核对过了");
  // Straight from one to the other, the dialog not gone in between (as when
  // a row is tapped while it still closes).
  await page
    .getByRole("main")
    .getByRole("button", { name: /小满/, includeHidden: true })
    .dispatchEvent("click");
  await expect(dialog.getByRole("link", { name: /小满/ })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await dialog.getByRole("button", { name: "确认到账" }).click();
  await expect(confirm.getByLabel("原因")).toHaveValue("");
});
