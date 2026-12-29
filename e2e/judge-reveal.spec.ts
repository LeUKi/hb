import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
  type ActivityPasswords,
  encodeActivityEmoji,
  type JudgeChallengerList,
  type JudgeParam,
  type MyJudgmentList,
  type PublicActivity,
  type PublicJudge,
} from "../packages/contracts/src";
import { mockSession, openApp, viewer } from "./support/app";

// 先公开几行 (docs/judge-wake-design.md §7.1) on the web, against a mocked
// API: a 结束后公开 table shown a round at a time, on the 红包 page's list
// and to its 附带网页, as 定时更新 shows more of it.

const id = "71717171-7272-4737-8848-595959595959";
const path = `/🧧/${encodeActivityEmoji(id)}`;
const gameUrl = "https://game.example.com/play";
const HOUR = 3_600_000;

const rounds: JudgeParam = {
  key: "rounds",
  type: "table",
  label: "回合",
  revealAtEnd: true,
  minRows: 2,
  maxRows: 10,
  columns: [
    { key: "at", type: "time", label: "揭晓时间" },
    { key: "question", type: "text", label: "题目", maxLength: 40 },
    {
      key: "background",
      type: "textarea",
      label: "背景故事",
      maxLength: 300,
      required: false,
    },
    { key: "a", type: "text", label: "选项 A", maxLength: 14 },
    { key: "b", type: "text", label: "选项 B", maxLength: 14 },
    { key: "prize", type: "money", label: "小奖", required: false },
  ],
};
const lives: JudgeParam = { key: "lives", type: "integer", label: "几条命" };
const answers: JudgeParam = {
  key: "answers",
  type: "list",
  label: "彩蛋",
  revealAtEnd: true,
};

/** Today at noon, so each round's time is the same day's. */
const noon = new Date().setHours(12, 0, 0, 0);
const long = `岛上只剩两条船。\n\n一条往北，一条往南。\n${"没人知道哪条会沉，".repeat(29)}天快亮了。`;
const rows = [
  {
    at: noon,
    question: "上哪条船？",
    background: long,
    a: "往北",
    b: "往南",
    prize: 300,
  },
  {
    at: noon + HOUR,
    question: "开哪扇门？",
    background: null,
    a: "红门",
    b: "蓝门",
    prize: null,
  },
  {
    at: noon + 2 * HOUR,
    question: "信还是不信？",
    background: "他说桥断了。\n你听见水声。",
    a: "信",
    b: "不信",
    prize: 500,
  },
  {
    at: noon + 3 * HOUR,
    question: "留下还是离开？",
    background: null,
    a: "留下",
    b: "离开",
    prize: null,
  },
];

/** `n` rounds shown so far; over (`ended`), all of them. */
function judgeAt(n: number, ended = false): PublicJudge {
  return {
    protocol: 5,
    prompt: "发 1A 或 1B 选边",
    seedCommitment: "a".repeat(64),
    judged: 7,
    unclaimed: "100.00",
    judge: {
      id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
      name: "少数决",
      version: 1,
      author: { username: "maker", displayName: "小满" },
      listed: true,
      featured: false,
      bySiteOwner: false,
      basedOn: null,
    },
    params: [
      ended
        ? { param: rounds, value: rows }
        : { param: rounds, value: rows.slice(0, n), partial: true },
      { param: lives, value: 2 },
      ...(ended ? [{ param: answers, value: ["船底有字"] }] : []),
    ],
    sealedParams: {
      count: 2,
      commitment: "b".repeat(64),
      ...(ended ? { salt: "c".repeat(32) } : {}),
    },
    ...(ended
      ? {}
      : { wakeAt: new Date(Date.now() + 2 * 24 * HOUR).toISOString() }),
  };
}

/** The 红包, `state.judge` as it stands; its live channel when asked. */
async function mockRounds(page: Page, { live = false } = {}) {
  const state = { judge: judgeAt(2), ended: false };
  const sockets: WebSocketRoute[] = [];
  const activity = (): PublicActivity => ({
    id,
    title: "少数决",
    rewardType: "ldc",
    participationMode: "code",
    funding: "balance",
    status: state.ended ? "ended" : "active",
    author: {
      id: "author-e2e",
      username: "author",
      displayName: "小满",
      avatarUrl: null,
    },
    forceDedicated: true,
    topicUrl: null,
    openedAt: new Date(Date.now() - HOUR).toISOString(),
    deadlineAt: new Date(Date.now() + 5 * 24 * HOUR).toISOString(),
    quantity: { mode: "pool", left: "100.00" },
    reward: { mode: "code", totalAmount: "100.00" },
    beforeInfo: "",
    page: { url: gameUrl, host: "game.example.com" },
    judge: state.judge,
  });
  await mockSession(page, viewer);
  if (live)
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
  await page.route(`**/api/activities/${id}**`, (route) => {
    const rest = new URL(route.request().url()).pathname.slice(
      `/api/activities/${id}`.length,
    );
    const empty = { items: [], total: 0, nextCursor: null };
    const answers: Record<string, unknown> = {
      "": { activity: activity() },
      "/participation": { claim: null, registration: null },
      "/passwords": {
        passwords: [],
        hiddenCount: 0,
        canSolve: false,
      } satisfies ActivityPasswords,
      "/recipients": {
        items: [],
        nextCursor: null,
        titles: { highestClaimIds: [], lowestClaimIds: [] },
      },
      "/challengers": empty satisfies JudgeChallengerList,
      "/judgments": { ...empty, attempts: 0 } satisfies MyJudgmentList,
    };
    return Object.hasOwn(answers, rest)
      ? route.fulfill({ json: answers[rest] })
      : route.fulfill({ status: 404, json: { error: {} } });
  });
  let seq = 1;
  return {
    /** 定时更新 ran: this many shown now, or it is over; told if live. */
    show(n: number, ended = false) {
      state.judge = judgeAt(n, ended);
      state.ended = ended;
      for (const socket of sockets)
        socket.send(
          JSON.stringify({
            type: "activity",
            seq: seq++,
            activity: activity(),
          }),
        );
    },
    sockets,
  };
}

/** Its 判定器 dialog, the rounds opened. */
async function openRounds(page: Page) {
  await openApp(page, path);
  await page.locator("#code-entry").click();
  const dialog = page.getByRole("dialog", { name: "判定器「少数决」" });
  await dialog.getByText("回合：2 项 · 整份在红包结束后公开").click();
  await expect(dialog.getByText("回合 1", { exact: true })).toBeVisible();
  return dialog;
}

for (const [name, viewport] of [
  ["桌面", { width: 1280, height: 900 }],
  ["手机", { width: 390, height: 844 }],
] as const)
  test(`${name}：先公开的几回合按先后列出来，长的背景故事折起来，展开是全文，换行都在`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mockRounds(page);
    const dialog = await openRounds(page);
    await expect(
      dialog.getByText("揭晓时间：今天 12:00 · 题目：上哪条船？"),
    ).toBeVisible();
    await expect(
      dialog.getByText("选项 A：往北 · 选项 B：往南 · 小奖：3.00 LDC"),
    ).toBeVisible();
    // One with no story has no line for it; none of what is still to come.
    await expect(
      dialog.getByText("选项 A：红门 · 选项 B：蓝门 · 小奖：未填"),
    ).toBeVisible();
    await expect(dialog.getByText("背景故事")).toHaveCount(1);
    await expect(dialog.getByText("回合 3", { exact: true })).toHaveCount(0);
    // The other one 结束后公开 is still counted, this one no more.
    await expect(dialog.getByText("另有 1 项参数结束后公开")).toBeVisible();

    const text = dialog.getByText("岛上只剩两条船。");
    const line = await text.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).lineHeight),
    );
    const height = async () => (await text.boundingBox())?.height ?? 0;
    expect(await height()).toBeLessThan(line * 4.5);
    const more = dialog.getByRole("button", { name: "展开全文" });
    await expect(more).toHaveCount(1);
    await more.click();
    expect(await height()).toBeGreaterThan(line * 6);
    expect(await text.innerText()).toBe(long);
    await expect(
      dialog.getByRole("button", { name: "收起", exact: true }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      await dialog.evaluate((element) => {
        const scroller = element.querySelector(".view-scroll");
        return scroller ? scroller.scrollWidth - scroller.clientWidth : -1;
      }),
    ).toBe(0);
  });

test("定时更新以后，新公开的一回合接在后面，打开的都还开着；结束后全部公开，不再写其余的", async ({
  page,
}) => {
  const hongbao = await mockRounds(page, { live: true });
  const dialog = await openRounds(page);
  await dialog.getByRole("button", { name: "展开全文" }).click();
  await expect.poll(() => hongbao.sockets.length).toBeGreaterThan(0);
  hongbao.show(3);
  await expect(dialog.getByText("回合 3", { exact: true })).toBeVisible();
  await expect(dialog.getByText("他说桥断了。")).toBeVisible();
  await expect(
    dialog.getByText("回合：3 项 · 整份在红包结束后公开"),
  ).toBeVisible();
  // The long story is still open, and the short one needs no 展开.
  await expect(dialog.getByRole("button", { name: "收起" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "展开全文" })).toHaveCount(0);

  hongbao.show(4, true);
  await expect(dialog.getByText("回合 4", { exact: true })).toBeVisible();
  await expect(dialog.getByText("回合：4 项", { exact: true })).toBeVisible();
  await expect(dialog.getByText("整份在红包结束后公开")).toHaveCount(0);
  await expect(dialog.getByText("项参数结束后公开")).toHaveCount(0);
  await expect(dialog.getByText("彩蛋：1 项")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "收起" })).toBeVisible();
});

test("没接上实时推送，页面自己再读时也跟上，不收起打开的", async ({ page }) => {
  const hongbao = await mockRounds(page);
  const dialog = await openRounds(page);
  await dialog.getByRole("button", { name: "展开全文" }).click();
  hongbao.show(3);
  await expect(dialog.getByText("回合 3", { exact: true })).toBeVisible({
    timeout: 12_000,
  });
  await expect(dialog.getByRole("button", { name: "收起" })).toBeVisible();
});

test("附带网页从 hongbao.params 拿到公开了的几回合，知道不是全部；定时更新以后收到新的，网页不重新打开", async ({
  page,
}) => {
  const hongbao = await mockRounds(page, { live: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().grantPermissions(["local-network-access"]);
  await page.addInitScript(() => {
    localStorage.setItem("hb.page-sites", JSON.stringify(["game.example.com"]));
  });
  let loads = 0;
  await page.context().route("https://game.example.com/**", (route) => {
    if (new URL(route.request().url()).pathname === "/play") loads += 1;
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><title>少数决</title><h1>少数决</h1><script src="${new URL(page.url()).origin}/sdk/v1.js"></script>`,
    });
  });
  await openApp(page, path);
  await page.locator("#page-button").click();
  await expect(
    page
      .frameLocator("iframe[title='game.example.com 的网页']")
      .getByRole("heading", { name: "少数决" }),
  ).toBeVisible();
  const frame = page.frame({ url: gameUrl });
  if (!frame) throw new Error("GAME_FRAME_MISSING");
  await frame.waitForFunction(() => "hb" in window);
  type Said = { params: Record<string, unknown>; partialParams?: string[] };
  type Game = {
    hb: {
      ready(): Promise<{ hongbao: Said }>;
      on(kind: "hongbao", listener: (hongbao: Said) => void): void;
    };
    told: Said[];
  };
  const first = await frame.evaluate(async () => {
    const game = window as unknown as Game;
    game.told = [];
    game.hb.on("hongbao", (said) => game.told.push(said));
    const { params, partialParams } = (await game.hb.ready()).hongbao;
    return { params, partialParams };
  });
  expect(first).toEqual({
    params: { rounds: rows.slice(0, 2), lives: 2 },
    partialParams: ["rounds"],
  });
  const last = () =>
    frame.evaluate(() => {
      const said = (window as unknown as Game).told.at(-1);
      return said && { params: said.params, partialParams: said.partialParams };
    });
  await expect.poll(() => hongbao.sockets.length).toBeGreaterThan(0);
  hongbao.show(3);
  await expect.poll(last).toEqual({
    params: { rounds: rows.slice(0, 3), lives: 2 },
    partialParams: ["rounds"],
  });
  hongbao.show(4, true);
  await expect.poll(last).toEqual({
    params: { rounds: rows, lives: 2, answers: ["船底有字"] },
  });
  expect(loads).toBe(1);
});
