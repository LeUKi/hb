import { expect, type Page, test } from "@playwright/test";
import {
  emptyActivityInput,
  encodeActivityEmoji,
  type JudgeRecordFacts,
  type JudgeRecordList,
  type JudgeRecordPeople,
  type ManagedActivity,
  type PublicActivity,
} from "../packages/contracts/src";
import { type MockUser, mockSession, openApp } from "./support/app";

// 判定记录 (docs/judge-records-design.md): a 代码判定红包's 尝试统计 — the
// timeline with failures among it, 按人 and one person's whole record,
// 按内容 as before — for its sender.

const id = "99999999-8888-4777-8666-555555555555";
const code = encodeActivityEmoji(id);
const author: MockUser = {
  id: "author-e2e",
  username: "author",
  displayName: "小满",
  avatarUrl: null,
  isAdmin: false,
};
const openedAt = new Date(Date.now() - 3_600_000).toISOString();
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const xiaoming = {
  id: "11111111-2222-4333-8444-555555555555",
  username: "xiaoming",
  displayName: "小明",
  avatarUrl: null,
  level: 1,
};
const xiaohong = {
  id: "66666666-7777-4888-8999-000000000000",
  username: "xiaohong",
  displayName: "小红",
  avatarUrl: null,
  level: 2,
};

function publicActivity(): PublicActivity {
  return {
    id,
    title: "猜数字",
    rewardType: "ldc",
    participationMode: "code",
    status: "active",
    author: { ...author, avatarUrl: null },
    forceDedicated: true,
    topicUrl: null,
    openedAt,
    deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
    quantity: { mode: "exact", total: 3, claimed: 1, remaining: 2 },
    beforeInfo: "",
    judge: {
      protocol: 4,
      prompt: "猜 1 到 100",
      seedCommitment: "a".repeat(64),
      judged: 3,
    },
  } as PublicActivity;
}

const timeline: JudgeRecordList["items"] = [
  {
    kind: "judged",
    at: minutesAgo(1),
    user: xiaohong,
    attempt: 2,
    input: "42",
    claimed: true,
    amount: "0.50",
    asked: "0.80",
    note: "cap",
    message: "猜对了",
    announce: "小红猜中了",
  },
  {
    kind: "failed",
    at: minutesAgo(2),
    user: xiaoming,
    failure: "threw",
    detail: "炸了",
  },
  {
    kind: "judged",
    at: minutesAgo(3),
    user: xiaohong,
    attempt: 1,
    input: "50",
    claimed: false,
    message: "大了",
  },
];

const move = (added: string, pending: string, settled = false) => ({
  added,
  pending,
  settled,
});

/** On protocol 5 (docs/multi-prize-design.md): amounts pend, then settle. */
const table: JudgeRecordList["items"] = [
  {
    kind: "judged",
    at: minutesAgo(1),
    user: xiaohong,
    attempt: 3,
    input: "散桌",
    claimed: true,
    amount: "1.20",
    moved: move("0.00", "1.20", true),
    others: [
      { name: "小明", moved: move("0.00", "0.70", true), amount: "0.70" },
      { name: "阿飞", moved: move("0.00", "0.00", true) },
    ],
  },
  {
    kind: "judged",
    at: minutesAgo(2),
    user: xiaohong,
    attempt: 2,
    input: "抢",
    claimed: false,
    moved: move("0.40", "1.20"),
    message: "抢到了",
    others: ["小明", "阿飞", "秋", "Neo"].map((name) => ({
      name,
      moved: move("-0.10", "0.70"),
    })),
  },
  {
    kind: "judged",
    at: minutesAgo(3),
    user: xiaohong,
    attempt: 1,
    input: "看看",
    claimed: false,
    moved: move("0.00", "0.80"),
  },
  {
    kind: "judged",
    at: minutesAgo(4),
    user: xiaoming,
    attempt: 1,
    input: "弃牌",
    claimed: false,
    moved: move("-0.20", "0.80"),
  },
];

/** 封票 and not over (docs/judge-wake-design.md §5): another's, one's own. */
const closed: JudgeRecordList["items"] = [
  {
    kind: "judged",
    at: minutesAgo(1),
    user: xiaohong,
    attempt: 1,
    claimed: false,
    moved: move("0.40", "1.20"),
  },
  {
    kind: "judged",
    at: minutesAgo(2),
    user: { ...author, avatarUrl: null, level: 3 },
    attempt: 1,
    input: "我出的",
    claimed: false,
    moved: move("0.10", "0.10"),
  },
];

/** 小明's record there: his own, and what 小红's did to him. */
const mingsRecord: JudgeRecordList["items"] = [
  ...table.slice(3),
  {
    kind: "moved",
    at: minutesAgo(2),
    user: xiaohong,
    attempt: 2,
    moved: move("-0.10", "0.70"),
    message: "被抢走了",
  },
  {
    kind: "moved",
    at: minutesAgo(1),
    user: xiaohong,
    attempt: 3,
    moved: move("0.00", "0.70", true),
    amount: "0.70",
  },
];

/**
 * With 到点执行 (docs/judge-wake-design.md §3), 封票 until it ends (§5): one
 * that moved people, one that failed and paused it, a judgment nobody may
 * read yet.
 */
const rounds: JudgeRecordList["items"] = [
  {
    kind: "wake",
    at: minutesAgo(1),
    n: 4,
    dueAt: minutesAgo(1),
    people: 12,
    notified: 9,
    others: ["小明", "小红", "阿飞", "秋"].map((name, index) => ({
      name,
      moved: move(index ? "0.10" : "-0.20", index ? "0.40" : "0.00"),
    })),
    ends: true,
  },
  {
    kind: "wake",
    at: minutesAgo(10),
    n: 3,
    dueAt: minutesAgo(25),
    people: 0,
    notified: 1,
    reveal: [{ label: "回合", rows: 3 }],
  },
  {
    kind: "wake",
    at: minutesAgo(20),
    n: 2,
    dueAt: minutesAgo(20),
    people: 0,
    notified: 5,
  },
  {
    kind: "wake",
    at: minutesAgo(30),
    n: 1,
    dueAt: minutesAgo(30),
    people: 0,
    notified: 0,
    failure: "threw",
    detail: "rounds is not iterable",
  },
  {
    kind: "judged",
    at: minutesAgo(40),
    user: xiaohong,
    attempt: 1,
    claimed: false,
    moved: move("0.00", "0.30"),
  },
];

/** 小明's there: what each 到点执行 did to him or told him. */
const mingsRounds: JudgeRecordList["items"] = [
  {
    kind: "judged",
    at: minutesAgo(41),
    user: xiaoming,
    attempt: 1,
    claimed: false,
    moved: move("0.20", "0.20"),
  },
  {
    kind: "wake",
    at: minutesAgo(10),
    n: 2,
    dueAt: minutesAgo(25),
    people: 0,
    notified: 1,
    message: "别忘了选",
  },
  {
    kind: "wake",
    at: minutesAgo(1),
    n: 3,
    dueAt: minutesAgo(1),
    people: 12,
    notified: 9,
    moved: move("-0.20", "0.00"),
    message: "第 3 轮揭晓：你出局了",
  },
];

const oldFacts: JudgeRecordFacts = {
  judged: 2,
  people: 2,
  claimedPeople: 1,
  paid: "0.50",
  failed: 1,
  wakes: 0,
};
const tableFacts: JudgeRecordFacts = {
  judged: 4,
  people: 30,
  claimedPeople: 2,
  paid: "1.90",
  selfClaimed: true,
  pending: "0.00",
  failed: 0,
  wakes: 0,
};

async function mockRecords(
  page: Page,
  {
    five = false,
    ended = false,
    waking = false,
    sealed = false,
    fresh = false,
  }: {
    five?: boolean;
    ended?: boolean;
    waking?: boolean;
    sealed?: boolean;
    /** Opened a moment ago: nobody has submitted, until setFacts. */
    fresh?: boolean;
  } = {},
) {
  const asked: string[] = [];
  let facts =
    five || sealed
      ? tableFacts
      : fresh
        ? { ...oldFacts, judged: 0, failed: 0, people: 0 }
        : oldFacts;
  const rows = waking ? rounds : sealed ? closed : five ? table : timeline;
  await mockSession(page, author);
  await page.route(`**/api/activities/${id}`, (route) =>
    route.fulfill({ json: { activity: publicActivity() } }),
  );
  await page.route(`**/api/me/activities/${id}`, (route) =>
    route.fulfill({
      json: {
        activity: {
          id,
          title: "猜数字",
          rewardType: "ldc",
          participationMode: "code",
          forceDedicated: true,
          status: ended ? "ended" : "active",
          version: 2,
          createdAt: openedAt,
          openedAt,
          deadlineAt: publicActivity().deadlineAt,
          topicUrl: null,
          totalCount: 3,
          claimedCount: 1,
          author: publicActivity().author,
          ...(sealed ? { judgeSealed: { held: true } } : {}),
          config: {
            ...emptyActivityInput(),
            title: "猜数字",
            forceDedicated: true,
            participationMode: "code",
            funding: "balance",
          },
        } as ManagedActivity,
      },
    }),
  );
  await page.route(`**/api/me/activities/${id}/judge-facts`, (route) => {
    asked.push(`facts:${facts.judged}`);
    return route.fulfill({ json: facts });
  });
  await page.route(`**/api/me/activities/${id}/judge-timeline**`, (route) => {
    const filter = new URL(route.request().url()).searchParams.get("filter");
    asked.push(`timeline:${filter}`);
    const items = (facts.judged ? rows : []).filter((item) =>
      filter === "failed"
        ? item.kind === "failed"
        : filter === "claimed" || filter === "settled"
          ? item.kind === "judged" && item.claimed
          : filter === "deducted"
            ? Number(item.kind === "judged" && item.moved?.added) < 0
            : true,
    );
    return route.fulfill({ json: { items, nextCursor: null } });
  });
  const people: JudgeRecordPeople["items"] = five
    ? [
        {
          user: xiaohong,
          judged: 3,
          amount: "1.20",
          settled: true,
          lastAt: minutesAgo(1),
        },
        {
          user: xiaoming,
          judged: 1,
          amount: "0.70",
          settled: true,
          lastAt: minutesAgo(4),
        },
      ]
    : [
        { user: xiaohong, judged: 2, amount: "0.50", lastAt: minutesAgo(1) },
        { user: xiaoming, judged: 1, lastAt: minutesAgo(2) },
      ];
  await page.route(`**/api/me/activities/${id}/judge-people**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`/judge-people/${xiaohong.id}`)) {
      asked.push("person");
      return route.fulfill({
        json: {
          items: [...timeline]
            .reverse()
            .filter(
              (item) => item.kind !== "wake" && item.user.id === xiaohong.id,
            ),
          nextCursor: null,
          person: people[0],
        } satisfies JudgeRecordList,
      });
    }
    if (url.pathname.endsWith(`/judge-people/${xiaoming.id}`))
      return route.fulfill({
        json: {
          items: waking ? mingsRounds : mingsRecord,
          nextCursor: null,
          person: people[1],
        } satisfies JudgeRecordList,
      });
    const q = url.searchParams.get("q");
    asked.push(`people:${url.searchParams.get("sort")}${q ? `:${q}` : ""}`);
    return route.fulfill({
      json: {
        items: people.filter((row) => row.user.displayName.includes(q ?? "")),
        nextCursor: null,
      } satisfies JudgeRecordPeople,
    });
  });
  const text = (
    password: string,
    attempts: number,
    paid: number,
    addedAttempts: number,
  ) => ({
    password,
    attempts,
    uniqueUsers: 1,
    matchedAttempts: paid,
    matchedUsers: paid,
    unmatchedAttempts: attempts - paid,
    successfulClaims: paid,
    ...(five ? { addedAttempts } : {}),
  });
  await page.route(`**/api/me/activities/${id}/statistics**`, (route) => {
    asked.push("content");
    return route.fulfill({
      json: {
        totalAttempts: 2,
        uniqueUsers: 1,
        matchedAttempts: 1,
        successfulClaims: 1,
        items: five
          ? [text("抢", 8, 0, 6), text("散桌", 4, 1, 0), text("看看", 2, 0, 0)]
          : [text("50", 1, 0, 0)],
        validPasswords: [],
        nextCursor: null,
        ...(sealed ? { items: [], sealed: true } : {}),
      },
    });
  });
  return {
    asked,
    setFacts: (next: JudgeRecordFacts) => {
      facts = next;
    },
  };
}

test.describe("判定记录", () => {
  test("代码判定红包的尝试统计是判定记录：四个数，时间线里判定和出错排在一起，筛选出错", async ({
    page,
  }) => {
    const { asked } = await mockRecords(page);
    await openApp(page, `/🧧/${code}/📊`);
    await expect(page).toHaveTitle("判定记录 · 猜数字 · lafish的红包站");
    await expect(
      page.getByRole("heading", { name: "判定记录", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("每一次提交和判定器的判定，只有你看得到。"),
    ).toBeVisible();
    for (const text of ["2 次", "2 人", "1 人", "发出 0.50 LDC"])
      await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
    const rows = page.locator("main li");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("第 2 次");
    await expect(rows.nth(0)).toContainText("42");
    await expect(rows.nth(0)).toContainText("领到 0.50 LDC");
    await expect(rows.nth(0)).toContainText("判定器给 0.80，按上限发 0.50");
    await expect(rows.nth(0)).toContainText("回复：猜对了");
    await expect(rows.nth(0)).toContainText("动态：小红猜中了");
    await expect(rows.nth(1)).toContainText("出错 · 代码报错");
    await expect(rows.nth(1)).toContainText("炸了");
    await expect(rows.nth(2)).toContainText("没领到");
    await page.getByRole("button", { name: "出错", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(page).toHaveURL(/[?&]filter=failed/);
    expect(asked).toContain("timeline:failed");
  });

  test("按人：每人一行，点开是这个人的全部，旧的在上；按内容同原来的提交的内容", async ({
    page,
  }) => {
    const { asked } = await mockRecords(page);
    await openApp(page, `/🧧/${code}/📊?tab=people`);
    await expect(page.getByText("提交 2 次")).toBeVisible();
    await expect(page.getByText("领到 0.50")).toBeVisible();
    await page.getByRole("button", { name: "提交多的" }).click();
    await expect.poll(() => asked).toContain("people:most");
    await page.getByRole("button", { name: /小红/ }).first().click();
    const dialog = page.getByRole("dialog", { name: /小红/ });
    await expect(dialog).toBeVisible();
    const items = dialog.locator("li");
    await expect(items).toHaveCount(2);
    await expect(
      dialog.getByText("提交 2 次 · 领到 0.50 LDC · 等级 2"),
    ).toBeVisible();
    await expect(items.nth(0)).toContainText("第 1 次");
    await expect(items.nth(1)).toContainText("第 2 次");
    // The title says who: not again on every row.
    await expect(items.nth(0)).not.toContainText("小红");
    await dialog.getByRole("button", { name: "关闭" }).click();
    await page.getByRole("button", { name: "按内容" }).click();
    await expect(
      page.getByText(
        "同样的内容合成一行，按提交次数从多到少排。每一次提交发没发，看的是判定器那一次的判定。",
      ),
    ).toBeVisible();
    await expect(page.getByText("1 次 · 1 人")).toBeVisible();
  });

  test("定时更新是一行：改了谁、通知了几个人、结束了红包、晚了多久、为什么出错；结束前保密时输入写结束后才看得到；一个人的记录里也有", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockRecords(page, { five: true, waking: true });
    await openApp(page, `/🧧/${code}/📊`);
    const rows = page.locator("main li");
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0)).toContainText("定时更新");
    await expect(rows.nth(0)).toContainText("改了 12 人的金额");
    await expect(rows.nth(0)).toContainText(
      "小明 −0.20、小红 +0.10、阿飞 +0.10 等",
    );
    await expect(rows.nth(0)).toContainText("微通知发给 9 人");
    await expect(rows.nth(0)).toContainText("判定器结束了这个红包");
    await expect(rows.nth(0)).not.toContainText("原定");
    // Nobody's: nothing to open.
    await expect(rows.nth(0).getByRole("button")).toHaveCount(0);
    await expect(rows.nth(1)).toContainText("定时更新");
    await expect(rows.nth(1)).toContainText("金额没变");
    await expect(rows.nth(1)).toContainText("微通知发给 1 人");
    await expect(rows.nth(1)).toContainText("回合已公开前 3 项");
    await expect(rows.nth(1)).toContainText("原定");
    // It only told people: that is what it says, not what did not change.
    await expect(rows.nth(2)).toContainText("给 5 人发了微通知");
    await expect(rows.nth(2)).not.toContainText("微通知发给");
    await expect(rows.nth(2)).not.toContainText("金额没变");
    await expect(rows.nth(3)).toContainText("出错 · 代码报错");
    await expect(rows.nth(3)).toContainText("rounds is not iterable");
    await expect(rows.nth(3)).toContainText("红包暂停了领取");
    await expect(rows.nth(3)).not.toContainText("微通知");
    await expect(rows.nth(4)).toContainText("结束后才看得到");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);

    await page.getByRole("button", { name: "按人" }).click();
    await page.getByRole("button", { name: /小明/ }).first().click();
    const items = page.getByRole("dialog", { name: /小明/ }).locator("li");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText("结束后才看得到");
    // Only told something: news, not a judgment that came to nothing.
    await expect(items.nth(1)).toContainText("新消息 · ");
    await expect(items.nth(1)).toContainText("别忘了选");
    await expect(items.nth(1)).not.toContainText("金额没变");
    await expect(items.nth(2)).toContainText("定时更新 · ");
    await expect(items.nth(2)).toContainText("−0.20 → 0.00");
    await expect(items.nth(2)).toContainText("第 3 轮揭晓：你出局了");
    // How many others were told is not his.
    await expect(items.nth(2)).not.toContainText("微通知");
  });

  test("有新的提交时，时间线顶上写有 N 次新的提交，点了读最新的", async ({
    page,
  }) => {
    const { asked, setFacts } = await mockRecords(page);
    await page.clock.install();
    await openApp(page, `/🧧/${code}/📊`);
    await expect(page.locator("main li")).toHaveCount(3);
    setFacts({ ...oldFacts, judged: 4 });
    await page.clock.runFor(16_000);
    const fresh = page.getByRole("button", { name: "有 2 次新的提交" });
    await expect(fresh).toBeVisible();
    const before = asked.filter((item) => item === "timeline:all").length;
    await fresh.click();
    await expect
      .poll(() => asked.filter((item) => item === "timeline:all").length)
      .toBeGreaterThan(before);
    await expect(fresh).toBeHidden();
  });

  test("还没有人提交时开着：有人提交就自己读出来，不留着“还没有人提交”等人点", async ({
    page,
  }) => {
    const { setFacts } = await mockRecords(page, { fresh: true });
    await page.clock.install();
    await openApp(page, `/🧧/${code}/📊`);
    await expect(page.getByText("还没有人提交")).toBeVisible();
    setFacts(oldFacts);
    await page.clock.runFor(16_000);
    await expect(page.locator("main li")).toHaveCount(3);
    await expect(page.getByText("还没有人提交")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /次新的提交$/ })).toHaveCount(
      0,
    );
  });

  test("定时更新跑完、没有人提交：时间线和按人也说有新的记录，点了读最新的；只看出错和按内容不说", async ({
    page,
  }) => {
    const { asked, setFacts } = await mockRecords(page, { waking: true });
    await page.clock.install();
    await openApp(page, `/🧧/${code}/📊`);
    await expect(page.locator("main li").first()).toBeVisible();
    const fresh = page.getByRole("button", { name: "有新的记录", exact: true });
    const press = async (wakes: number, list: string) => {
      setFacts({ ...oldFacts, wakes });
      await page.clock.runFor(16_000);
      await expect(fresh).toBeVisible();
      const before = asked.filter((item) => item === list).length;
      await fresh.click();
      await expect
        .poll(() => asked.filter((item) => item === list).length)
        .toBeGreaterThan(before);
      await expect(fresh).toBeHidden();
    };
    await press(1, "timeline:all");
    await page.getByRole("button", { name: "按人", exact: true }).click();
    await expect(page.getByText("提交 2 次")).toBeVisible();
    await press(2, "people:recent");
    // Nothing of a 到点执行 is in what was typed.
    await page.getByRole("button", { name: "按内容", exact: true }).click();
    await expect.poll(() => asked).toContain("content");
    const reads = asked.length;
    setFacts({ ...oldFacts, wakes: 3 });
    await page.clock.runFor(16_000);
    await expect.poll(() => asked.length).toBeGreaterThan(reads);
    await expect(page.getByRole("button", { name: /^有/ })).toHaveCount(0);
  });

  test("按刷新时，正在看的列表也读到最新的，不再说有新的提交", async ({
    page,
  }) => {
    const { asked, setFacts } = await mockRecords(page);
    await openApp(page, `/🧧/${code}/📊`);
    await expect(page.locator("main li")).toHaveCount(3);
    for (const [index, [tab, list]] of [
      ["时间线", "timeline:all"],
      ["按人", "people:recent"],
      ["按内容", "content"],
    ].entries()) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      await expect.poll(() => asked).toContain(list);
      setFacts({ ...oldFacts, judged: 5 + index });
      asked.length = 0;
      await page.getByRole("button", { name: "刷新" }).click();
      await expect.poll(() => asked).toEqual([`facts:${5 + index}`, list]);
      await expect(page.getByText(`${5 + index} 次`).first()).toBeVisible();
      await expect(page.getByRole("button", { name: /新的提交/ })).toHaveCount(
        0,
      );
    }
    // The list not read: what is there stays, and the page says so.
    await page.route("**/statistics**", (route) =>
      route.fulfill({ status: 503, json: { error: {} } }),
    );
    await page.getByRole("button", { name: "刷新" }).click();
    await expect(page.getByText("刷新失败，当前内容已保留。")).toBeVisible();
    await expect(page.getByText("1 次 · 1 人")).toBeVisible();
  });

  test("只看出错时，只数新的出错记录；别的筛选只写有新的提交；按人和按内容也有", async ({
    page,
  }) => {
    const { asked, setFacts } = await mockRecords(page);
    await page.clock.install();
    await openApp(page, `/🧧/${code}/📊?filter=failed`);
    await expect(page.locator("main li")).toHaveCount(1);
    setFacts({ ...oldFacts, judged: 9 });
    await page.clock.runFor(16_000);
    await expect.poll(() => asked).toContain("facts:9");
    await expect(page.getByRole("button", { name: /^有/ })).toHaveCount(0);
    setFacts({ ...oldFacts, judged: 9, failed: 3 });
    await page.clock.runFor(16_000);
    await expect(
      page.getByRole("button", { name: "有 2 条新的出错记录" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "领到的", exact: true }).click();
    // Not counted: with the clock moved on by hand, the list before it
    // stays as it fades.
    await expect(page.getByText("领到 0.50 LDC")).toBeVisible();
    setFacts({ ...oldFacts, judged: 11, failed: 3 });
    await page.clock.runFor(16_000);
    await expect(
      page.getByRole("button", { name: "有新的提交", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "按人" }).click();
    await expect(page.getByText("提交 2 次")).toBeVisible();
    setFacts({ ...oldFacts, judged: 12, failed: 3 });
    await page.clock.runFor(16_000);
    await expect(
      page.getByRole("button", { name: "有 1 次新的提交" }),
    ).toBeVisible();
  });

  test("第五版：筛选是加了金额、扣了金额和结算，旧地址里的领到的当作结算；一行右边写加了多少，下面写还改了谁的", async ({
    page,
  }) => {
    const { asked } = await mockRecords(page, { five: true });
    await openApp(page, `/🧧/${code}/📊?filter=claimed`);
    await expect(
      page.getByText("发出 1.90 LDC，不含你自领的", { exact: true }),
    ).toBeVisible();
    const filter = page.getByRole("group", { name: "结果筛选" });
    await expect(filter.getByRole("button")).toHaveText([
      "全部",
      "加了金额",
      "扣了金额",
      "结算",
      "出错",
    ]);
    const rows = page.locator("main li");
    await expect(rows).toHaveCount(1);
    expect(asked.filter((item) => item.startsWith("timeline"))).toEqual([
      "timeline:settled",
    ]);
    await expect(rows.nth(0)).toContainText("结算 1.20 LDC");
    await expect(rows.nth(0)).toContainText(
      "还结算了 2 个人：小明 0.70 LDC、阿飞 0.00 LDC",
    );
    await filter.getByRole("button", { name: "全部" }).click();
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).toContainText("+0.40 → 1.20");
    await expect(rows.nth(1)).toContainText(
      "还改了 4 个人的金额：小明 −0.10、阿飞 −0.10、秋 −0.10 等",
    );
    await expect(rows.nth(2)).toContainText("金额没变，还是 0.80");
    await filter.getByRole("button", { name: "扣了金额" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText("−0.20 → 0.80");
    await expect(page).toHaveURL(/[?&]filter=deducted/);
    await page.getByRole("button", { name: "按内容" }).click();
    await expect(
      page.getByText(
        "同样的内容合成一行，按提交次数从多到少排。绿色是加了金额或者发出奖励的次数。",
      ),
    ).toBeVisible();
    await expect(rows.nth(0)).toContainText("加了金额 6 次");
    await expect(rows.nth(1)).toContainText("领取 1 人");
    await expect(rows.nth(2)).toContainText("没有加过金额");
    await expect(page.getByText("发了", { exact: true })).toHaveCount(0);
  });

  test("第五版，已结束：看结算时说明统一结算的人在按人里；一个人的记录里有别人改到他的那几次", async ({
    page,
  }) => {
    await mockRecords(page, { five: true, ended: true });
    await openApp(page, `/🧧/${code}/📊?filter=settled`);
    await expect(
      page.getByText("红包结束时统一结算的人不在这里，每个人领到多少看"),
    ).toBeVisible();
    await page.getByRole("button", { name: "“按人”" }).click();
    await expect(page).toHaveURL(/tab=people/);
    await expect(page).toHaveURL(/sort=claimed/);
    await page.getByRole("button", { name: /小明/ }).click();
    const dialog = page.getByRole("dialog", { name: /小明/ });
    await expect(
      dialog.getByText("提交 1 次 · 已结算 0.70 LDC · 等级 1"),
    ).toBeVisible();
    const items = dialog.locator("li");
    await expect(items).toHaveCount(3);
    await expect(items.nth(1)).toContainText("小红的第 2 次");
    await expect(items.nth(1)).toContainText("−0.10 → 0.70");
    await expect(items.nth(1)).toContainText("回复：被抢走了");
    await expect(items.nth(2)).toContainText("结算 0.70 LDC");
  });

  test("按人：参加的人多时能搜昵称或用户名，搜什么记在地址里", async ({
    page,
  }) => {
    const { asked } = await mockRecords(page, { five: true });
    await openApp(page, `/🧧/${code}/📊?tab=people`);
    const rows = page.locator("main li");
    await expect(rows).toHaveCount(2);
    const search = page.getByRole("searchbox", { name: "搜昵称或用户名" });
    // On a phone too the 用户名 is there to see: it is searched as well.
    await expect(rows.nth(0)).toContainText("@xiaohong");
    await search.fill("小明");
    await expect(rows).toHaveCount(1);
    expect(asked).toContain("people:recent:小明");
    await expect(page).toHaveURL(/[?&]q=/);
    await search.fill("成语");
    await expect(page.getByText("没有找到“成语”")).toBeVisible();
    await openApp(page, page.url());
    await expect(search).toHaveValue("成语");
    await search.fill("");
    await expect(rows).toHaveCount(2);
    await expect(page).not.toHaveURL(/[?&]q=/);
    // Text, whatever it looks like.
    await openApp(page, `/🧧/${code}/📊?tab=people&q=true`);
    await expect(search).toHaveValue("true");
    await expect(page.getByText("没有找到“true”")).toBeVisible();
  });

  test("按人：人少时没有搜索框", async ({ page }) => {
    await mockRecords(page);
    await openApp(page, `/🧧/${code}/📊?tab=people`);
    await expect(page.getByText("提交 2 次")).toBeVisible();
    await expect(page.getByRole("searchbox")).toHaveCount(0);
  });

  test("结束前保密（judge-wake §5）：结束前别人的那几行没有输入，写结束后才看得到；自己的照常；按内容一样", async ({
    page,
  }) => {
    await mockRecords(page, { sealed: true });
    await openApp(page, `/🧧/${code}/📊`);
    await expect(
      page.getByText(
        "每一次提交和判定器的判定，只有你看得到。别人提交了什么、判定器怎么回复，结束后才看得到。",
      ),
    ).toBeVisible();
    const rows = page.locator("main li");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("小红");
    await expect(rows.nth(0)).toContainText("+0.40 → 1.20");
    await expect(rows.nth(0)).toContainText("结束后才看得到");
    await expect(rows.nth(1)).toContainText("我出的");
    await expect(rows.nth(1)).not.toContainText("结束后才看得到");
    await page.getByRole("button", { name: "按内容" }).click();
    await expect(
      page.getByText("红包结束前，红包站不给你看大家提交了什么。"),
    ).toBeVisible();
    await expect(page.getByText("还没有人提交")).toHaveCount(0);
  });
});
