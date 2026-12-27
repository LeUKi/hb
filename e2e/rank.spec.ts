import { expect, type Page, test } from "@playwright/test";
import type { RankEntry, RankMe, RankPage } from "../packages/contracts/src";
import {
  csrfToken,
  mockSession,
  openApp,
  setInArial,
  shown,
  viewer,
} from "./support/app";

// 排行榜 (07 §15) against a mocked API: anyone can look, 匿名 says nobody,
// the switches reach the server, and one's own row is held at the bottom
// until one's place is reached.

function entry(
  position: number,
  name: string | null,
  score: string,
  me = false,
): RankEntry {
  return {
    position,
    rank: position + 1,
    person: name
      ? { username: `user${position}`, displayName: name, avatarUrl: null }
      : null,
    me,
    score,
    amount: "120.00",
    people: 8,
    activities: 3,
    claims: 12,
  };
}

function rankPage(items: RankEntry[], extra: Partial<RankPage> = {}): RankPage {
  return {
    board: "sent",
    range: "week",
    computedAt: Date.now() - 60_000,
    total: items.length,
    items,
    nextCursor: null,
    me: null,
    ...extra,
  };
}

/** Answers /api/rank; records each query it got. */
async function answerRank(page: Page, body: (url: URL) => RankPage) {
  const seen: URLSearchParams[] = [];
  await page.route(
    (url) => url.pathname === "/api/rank",
    (route) => {
      const url = new URL(route.request().url());
      seen.push(url.searchParams);
      return route.fulfill({ json: body(url) });
    },
  );
  return seen;
}

test.describe("排行榜", () => {
  test("游客：领奖台和列表，匿名不说是谁，页签和时间范围写进地址", async ({
    page,
  }) => {
    await mockSession(page, null);
    const queries = await answerRank(page, (url) =>
      rankPage(
        url.searchParams.get("board") === "received"
          ? [
              entry(0, null, "315"),
              entry(1, "秋刀鱼", "285"),
              entry(2, null, "282"),
              entry(3, null, "234"),
            ]
          : [
              entry(0, "阿青", "1846"),
              entry(1, "老周", "615"),
              entry(2, "南风", "509"),
              entry(3, "木木", "374"),
              entry(4, null, "29.4"),
            ],
      ),
    );
    await openApp(page, "/rank");
    await expect(
      page.getByRole("heading", { level: 1, name: "排行榜" }),
    ).toBeVisible();
    await expect(page.getByText("你的排名")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "阿青" })).toBeVisible();
    await expect(shown(page, "第 1 名")).toBeVisible();
    // The score, and what it is made of: a line each on the podium.
    await expect(shown(page, "1,846")).toBeVisible();
    await expect(
      page.locator("main ol").getByText("发给 8 人", { exact: true }),
    ).toHaveCount(3);
    await expect(shown(page, "120.00 LDC · 发给 8 人 · 3 个红包")).toHaveCount(
      2,
    );
    await expect(shown(page, "匿名")).toHaveCount(1);

    await page.getByRole("button", { name: "领到" }).click();
    await expect(page).toHaveURL(/\/rank\?board=received$/);
    await expect(shown(page, "匿名")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "秋刀鱼" })).toBeVisible();
    await expect(
      page.locator("main ol").getByText("来自 8 人", { exact: true }),
    ).toHaveCount(3);
    await expect(shown(page, "120.00 LDC · 来自 8 人 · 3 个红包")).toHaveCount(
      1,
    );

    await page.getByRole("button", { name: "全部" }).click();
    await expect(page).toHaveURL(/board=received&range=all$/);
    // Each choice read once (the dev build mounts twice, reading again).
    await expect
      .poll(() => [...new Set(queries.map((query) => query.toString()))])
      .toEqual([
        "board=sent&range=week",
        "board=received&range=week",
        "board=received&range=all",
      ]);
  });

  test("登录后：你的排名和开关，你那一行贴在底部直到滚到你的位置", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const me: RankMe = {
      rank: 26,
      position: 25,
      score: "6.9",
      amount: "12.00",
      people: 4,
      activities: 2,
      claims: 5,
      visible: true,
    };
    const people = Array.from({ length: 30 }, (_, position) =>
      entry(
        position,
        position === 25 ? null : `第${position + 1}位`,
        String(100 - position),
        position === 25,
      ),
    );
    await answerRank(page, (url) => {
      const start = Number(url.searchParams.get("cursor") ?? 0);
      return rankPage(people.slice(start, start + 20), {
        total: 30,
        nextCursor: start === 0 ? "20" : null,
        me,
      });
    });
    const saves: { body: unknown; csrf: string | null }[] = [];
    await page.route("**/api/me/rank-visibility", (route) => {
      saves.push({
        body: route.request().postDataJSON(),
        csrf: route.request().headers()["x-csrf-token"] ?? null,
      });
      return route.fulfill({ json: { sent: false, received: false } });
    });
    await openApp(page, "/rank");
    await expect(shown(page, "第 26 名")).toBeVisible();
    // While 你的排名 says it, not held at the bottom as well.
    await expect(shown(page, "大家看得到你")).toHaveCount(1);
    await expect(page.locator(".sticky")).toHaveCount(0);
    const scroller = page.locator(".view-scroll").first();
    await scroller.evaluate((element) => element.scrollTo({ top: 620 }));
    // Past it, and one's place not reached: held.
    await expect(page.locator(".sticky")).toHaveCount(1);
    await expect(shown(page, "你")).toHaveCount(1);
    await expect(shown(page, "大家看得到你")).toHaveCount(2);
    await scroller.evaluate((element) => element.scrollTo({ top: 0 }));
    await expect(page.locator(".sticky")).toHaveCount(0);

    await page.getByRole("switch", { name: "在发出榜上显示我" }).click();
    await expect(shown(page, "别人看到匿名")).toHaveCount(1);
    await expect(
      shown(page, "别人看到的是“匿名”，名次和金额照常。"),
    ).toBeVisible();
    expect(saves).toEqual([
      { body: { board: "sent", visible: false }, csrf: csrfToken },
    ]);

    // Down to one's place: the held row goes, the list's own stays. Rows
    // open in place as they arrive: scroll again until it has settled.
    await expect(async () => {
      await scroller.evaluate((element) =>
        element.scrollTo({ top: element.scrollHeight }),
      );
      await expect(page.getByText("第30位", { exact: true })).toBeVisible({
        timeout: 1000,
      });
      await expect(page.locator(".sticky")).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    // No total at the end (the user's call): only that it is all here.
    await expect(shown(page, "已全部加载")).toBeVisible();
    await expect(shown(page, "你")).toHaveCount(1);
    // Back up over the first rows: held at the bottom again.
    await scroller.evaluate((element) => element.scrollTo({ top: 620 }));
    await expect(page.locator(".sticky")).toHaveCount(1);
  });

  test("只列前 100 名：名次在 100 以外的人，你那一行停在列表末尾", async ({
    page,
  }) => {
    await mockSession(page, viewer);
    const people = Array.from({ length: 100 }, (_, position) =>
      entry(position, `第${position + 1}位`, String(200 - position)),
    );
    await answerRank(page, (url) => {
      const start = Number(url.searchParams.get("cursor") ?? 0);
      return rankPage(people.slice(start, start + 20), {
        total: 130,
        nextCursor: start + 20 < 100 ? String(start + 20) : null,
        me: {
          rank: 126,
          position: 125,
          score: "1.0",
          amount: "1.00",
          people: 1,
          activities: 1,
          claims: 1,
          visible: false,
        },
      });
    });
    await openApp(page, "/rank");
    await expect(shown(page, "第 126 名")).toBeVisible();
    const scroller = page.locator(".view-scroll").first();
    // Rows open in place as they arrive, so a jump to the bottom can land
    // short of it: scroll again until the batch is there.
    for (const last of [40, 60, 80, 100])
      await expect(async () => {
        await scroller.evaluate((element) =>
          element.scrollTo({ top: element.scrollHeight }),
        );
        await expect(
          page.getByText(`第${last}位`, { exact: true }),
        ).toBeAttached({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
    await scroller.evaluate((element) =>
      element.scrollTo({ top: element.scrollHeight }),
    );
    await expect(shown(page, "只列前 100 名")).toBeVisible();
    await expect(page.getByText("第100位", { exact: true })).toBeVisible();
    // Still there at the end: one's place is past the list.
    await expect(page.locator(".sticky")).toHaveCount(1);
    await expect(shown(page, "你")).toHaveCount(1);
  });

  test("换页签以后，自己那一行看得见时不再贴一份在底部", async ({ page }) => {
    await mockSession(page, viewer);
    // Each board's people by their own names, so either list can be told
    // from the other: both are on the page while one takes the other's place.
    const people = (board: string) =>
      Array.from({ length: 14 }, (_, position) =>
        entry(position, `${board}第${position + 1}位`, "9.0", position === 9),
      );
    await answerRank(page, (url) => {
      const received = url.searchParams.get("board") === "received";
      const items = people(received ? "领到" : "发出");
      return rankPage(items, {
        board: received ? "received" : "sent",
        me: { ...items[9], rank: 10, position: 9, visible: true } as RankMe,
      });
    });
    await openApp(page, "/rank");
    const scroller = page.locator(".view-scroll").first();
    for (const [board, before] of [
      ["领到", "发出"],
      ["发出", "领到"],
    ]) {
      await expect(shown(page, `${before}第1位`)).toBeVisible();
      await page.getByRole("button", { name: board, exact: true }).click();
      await expect(shown(page, `${board}第1位`)).toBeVisible();
      await expect(shown(page, `${before}第1位`)).toHaveCount(0);
      // The page is still growing to the new list's height: scroll again
      // until its own row is there.
      await expect(async () => {
        await scroller.evaluate((element) => element.scrollTo({ top: 560 }));
        await expect(shown(page, `${board}第11位`)).toBeInViewport({
          timeout: 500,
        });
      }).toPass({ timeout: 15_000 });
      await page.waitForTimeout(300);
      await expect(page.locator(".sticky")).toHaveCount(0);
      await expect(shown(page, "你")).toBeInViewport();
    }
  });

  test("手机上一行一个人：不写红包个数，也不折行", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await mockSession(page, null);
    await answerRank(page, () =>
      rankPage(
        Array.from({ length: 6 }, (_, position) => ({
          ...entry(position, `第${position + 1}位`, String(900 - position)),
          amount: "10743.04",
          people: 268,
        })),
      ),
    );
    await openApp(page, "/rank");
    await setInArial(page);
    const parts = shown(page, "10,743.04 LDC · 发给 268 人");
    await expect(parts).toHaveCount(3);
    // One line of the small text (20px), not two.
    expect((await parts.last().boundingBox())?.height).toBeLessThan(24);
    // Where they do take two, no line begins or ends with the “·”.
    await page.setViewportSize({ width: 320, height: 780 });
    const people = page.getByText("发给 268 人", { exact: true }).last();
    const amount = page.getByText("10,743.04 LDC", { exact: true }).last();
    await expect(async () => {
      const [second, first] = await Promise.all([
        people.boundingBox(),
        amount.boundingBox(),
      ]);
      expect(second?.y).toBeGreaterThan((first?.y ?? 0) + 10);
      expect(second?.x).toBeCloseTo(first?.x ?? 0, 0);
    }).toPass({ timeout: 5000 });
    // The podium still says all three.
    await expect(shown(page, "3 个红包")).toHaveCount(3);
  });

  test("手机上领奖台的金额很长时，LDC 换到下一行，不出卡片", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await mockSession(page, null);
    await answerRank(page, () =>
      rankPage(
        Array.from({ length: 3 }, (_, position) => ({
          ...entry(position, `第${position + 1}位`, String(900 - position)),
          amount: "1234567.89",
        })),
      ),
    );
    await openApp(page, "/rank");
    const amounts = page.getByText("1,234,567.89 LDC", { exact: true });
    await expect(amounts).toHaveCount(3);
    // Room left on both sides of the text, inside its card.
    const room = await amounts.evaluateAll((lines) =>
      lines.flatMap((line) => {
        const card = line.closest("li")?.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(line);
        const box = text.getBoundingClientRect();
        return card ? [box.left - card.left, card.right - box.right] : [];
      }),
    );
    expect(room).toHaveLength(6);
    for (const side of room) expect(side).toBeGreaterThanOrEqual(3);
  });

  test("没人上榜：近 7 天提示换到全部", async ({ page }) => {
    await mockSession(page, null);
    await answerRank(page, () => rankPage([]));
    await openApp(page, "/rank");
    await expect(shown(page, "近 7 天还没有人上榜")).toBeVisible();
    await expect(shown(page, "换到“全部”看看。")).toBeVisible();
  });
});
