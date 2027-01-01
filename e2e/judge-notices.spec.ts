import { expect, type Page, test } from "@playwright/test";
import {
  type ActivityEndReason,
  type ActivityPasswords,
  type ClaimResult,
  encodeActivityEmoji,
  type JudgeChallengerList,
  type JudgeNoticesNeeded,
  type JudgeNoticesView,
  type JudgeReminder,
  type MyJudgment,
  type MyJudgmentList,
  type MyStanding,
  NOTICE_CATEGORIES,
  type NoticeSettingsView,
  type PublicActivity,
  type PublicJudge,
  type ReminderInput,
  type RemindersView,
} from "../packages/contracts/src";
import {
  mockSession,
  omniboxInput,
  openApp,
  reloadApp,
  shot,
  viewer,
} from "./support/app";

// 定时更新 and 判定器微通知 (docs/judge-wake-design.md §3, §4) on the web,
// against a mocked API that counts someone's 微通知 as the server does: what
// a first submission asks for, and how it goes again once they are there.

const id = "61616161-6262-4737-8848-595959595959";
const path = `/🧧/${encodeActivityEmoji(id)}`;
const title = "少数决";
const said = "参加要先预留 2 条微通知，有新消息时私信你，每次用 1 条";
const none = "没有预留微通知，有新消息时不会私信你";
const some = (count: number) =>
  `已预留 ${count} 条，有新消息时私信你，每次用 1 条`;
const one = some(1);
const gameUrl = "https://game.example.com/play";
/** Taken part: judged once, their 待结算 still open. */
const joined = (): Partial<State> => ({
  standing: { pending: "0.00", settled: false, view: null, link: null },
  judgments: [
    {
      attempt: 1,
      at: minutesAgo(5),
      input: "左",
      message: "记下了",
      moved: { added: "0.00", pending: "0.00", settled: false },
    },
  ],
});
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

type Submission = {
  submissionId: string;
  input: string;
  notices?: number;
};

type State = {
  judge: PublicJudge;
  /** Over, and why. */
  ended: ActivityEndReason | null;
  /** 可用, those of them with 7 days left, and set aside for this 红包. */
  free: number;
  lasting: number;
  reserved: number;
  /** How far the site's clock is behind this one. */
  behind?: number;
  standing: MyStanding | null;
  judgments: MyJudgment[];
  /** What each claim sent. */
  submissions: Submission[];
  /** While set, a claim that is judged waits for it. */
  hold?: Promise<void>;
  /** What a judged claim adds, "0.00" unless set. */
  adds?: string;
  /** The 判定器 has told no one a thing so far, nor said it will. */
  quiet?: boolean;
  /** Those the 判定器 offers them, to turn on in the 附带网页. */
  reminders: JudgeReminder[];
  /** 定时更新 is running. */
  waking: boolean;
  /** Counts of what it asks of them, and reads of the 红包. */
  reads: number;
  pageReads: number;
};

const waking = "时间到了，红包正在更新，请稍后再提交。";

async function mockWakeHongbao(page: Page, given: Partial<State> = {}) {
  const state: State = {
    ended: null,
    judge: {
      protocol: 5,
      prompt: "选左边还是右边",
      seedCommitment: "a".repeat(64),
      judged: 7,
      unclaimed: "1.00",
      notices: 2,
      wakeAt: new Date(Date.now() + 750_000).toISOString(),
    },
    free: 3,
    lasting: 3,
    reserved: 0,
    standing: null,
    judgments: [],
    submissions: [],
    reminders: [],
    waking: false,
    reads: 0,
    pageReads: 0,
    ...given,
  };
  const activity = (): PublicActivity => ({
    id,
    title,
    rewardType: "ldc",
    participationMode: "code",
    funding: "balance",
    status: state.ended ? "ended" : "active",
    ...(state.ended ? { endReason: state.ended } : {}),
    author: {
      id: "author-e2e",
      username: "author",
      displayName: "小满",
      avatarUrl: null,
    },
    forceDedicated: true,
    topicUrl: null,
    openedAt: minutesAgo(10),
    deadlineAt: new Date(Date.now() + 86_400_000).toISOString(),
    quantity: { mode: "pool", left: "1.00" },
    reward: { mode: "code", totalAmount: "1.00" },
    beforeInfo: "选人少的那边。",
    page: { url: gameUrl, host: "game.example.com" },
    judge: state.judge,
  });
  await mockSession(page, viewer);
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({ json: { available: false, availableMinor: 10 } }),
  );
  await page.route("**/api/me/notifications", (route) =>
    route.fulfill({
      json: {
        availability: "ok",
        switches: Object.fromEntries(
          NOTICE_CATEGORIES.map((category) => [category, true]),
        ) as NoticeSettingsView["switches"],
        groups: { judge: false, points: false },
        recent: [],
        reminders: [],
        mini: {
          ready: state.free + state.reserved,
          free: state.free,
          soonest: null,
          reserved: state.reserved
            ? [{ for: { kind: "judge", id }, count: state.reserved, title }]
            : [],
        },
      } satisfies NoticeSettingsView,
    }),
  );
  await page.route(`**/api/activities/${id}**`, async (route) => {
    const request = route.request();
    const rest = new URL(request.url()).pathname.slice(
      `/api/activities/${id}`.length,
    );
    if (rest === "") {
      state.pageReads += 1;
      return route.fulfill({ json: { activity: activity() } });
    }
    if (rest === "/participation")
      return route.fulfill({
        json: {
          claim: null,
          registration: null,
          ...(state.standing ? { standing: state.standing } : {}),
        },
      });
    if (rest === "/passwords")
      return route.fulfill({
        json: {
          passwords: [],
          hiddenCount: 0,
          canSolve: false,
        } satisfies ActivityPasswords,
      });
    if (rest === "/recipients")
      return route.fulfill({
        json: {
          items: [],
          nextCursor: null,
          titles: { highestClaimIds: [], lowestClaimIds: [] },
        },
      });
    if (rest === "/challengers")
      return route.fulfill({
        json: {
          items: [],
          total: 0,
          nextCursor: null,
        } satisfies JudgeChallengerList,
      });
    const own = state.judgments.filter((item) => !item.by && !item.wake);
    if (rest === "/judgments")
      return route.fulfill({
        json: {
          items: state.judgments,
          total: state.judgments.length,
          attempts: own.length,
          nextCursor: null,
        } satisfies MyJudgmentList,
      });
    // What a first submission asks of them, as the server counts it.
    const needs = () => {
      const need = own.length === 0 ? (state.judge.notices ?? 0) : 0;
      const usable = state.lasting + state.reserved;
      return {
        asked: need
          ? ({
              need,
              usable,
              missing: Math.max(0, need - usable),
            } satisfies JudgeNoticesNeeded)
          : null,
      };
    };
    if (rest === "/judge-notices") {
      state.reads += 1;
      const { asked } = needs();
      // As many as asked for in all: all that are missing or none.
      const wanted =
        request.method() === "PUT"
          ? (request.postDataJSON() as { reserved: number }).reserved
          : 0;
      const short = wanted - state.reserved;
      if (short > 0 && short <= state.free) {
        state.free -= short;
        state.reserved += short;
      }
      const missing = Math.max(0, wanted - state.reserved);
      await state.hold;
      return route.fulfill({
        json: {
          judgeNotices: asked && {
            ...asked,
            free: state.free,
            fit: state.lasting,
          },
          ...(own.length && state.judge.wakeAt && !state.quiet
            ? {
                next: {
                  reserved: state.reserved,
                  free: state.free,
                  fit: state.free,
                  more: state.free,
                },
              }
            : {}),
          ...(missing ? { short: missing - state.free } : {}),
        } satisfies JudgeNoticesView,
      });
    }
    if (rest.startsWith("/reminders")) {
      const put =
        request.method() === "PUT"
          ? (request.postDataJSON() as ReminderInput)
          : null;
      const keys =
        put?.keys ?? new URL(request.url()).searchParams.getAll("key");
      const some = state.reminders.filter(({ key }) => keys.includes(key));
      const off = some.filter(({ on }) => !on);
      // One set aside for each that is on; the rest of them is for the next.
      const need = state.reminders.filter(({ on }) => on).length + off.length;
      if (put) {
        const { on, reserve } = put;
        if (!some.length)
          return route.fulfill({
            status: 404,
            json: {
              error: {
                code: "REMINDER_NOT_FOUND",
                message: "这条提醒已经没有了，可能过了时间。",
              },
            },
          });
        const missing = Math.max(0, need - state.reserved);
        if (on && reserve && missing <= state.free) {
          state.free -= missing;
          state.reserved += missing;
        }
        if (!on || state.reserved >= need) for (const one of some) one.on = on;
      }
      return route.fulfill({
        json: {
          reminders: state.reminders,
          ...(off.some(({ on }) => !on) && put?.on !== false
            ? {
                need,
                next: {
                  reserved: Math.min(need, state.reserved),
                  free: state.free,
                  fit: state.free,
                  more: state.free,
                },
                able: Math.max(
                  0,
                  Math.min(
                    off.length,
                    off.length - (need - state.reserved - state.free),
                  ),
                ),
                now: Date.now() - (state.behind ?? 0),
              }
            : {}),
        } satisfies RemindersView,
      });
    }
    if (rest !== "/claim")
      return route.fulfill({ status: 404, json: { error: {} } });
    const body = request.postDataJSON() as Submission;
    state.submissions.push(body);
    if (state.waking)
      return route.fulfill({
        status: 503,
        json: { error: { code: "JUDGE_WAKING", message: waking } },
      });
    const { asked } = needs();
    if (asked && state.reserved < asked.need) {
      if ((body.notices ?? 0) < asked.need || asked.missing > 0)
        return route.fulfill({
          status: 409,
          json: {
            error: { code: "JUDGE_NOTICES", message: "要先预留微通知。" },
            judgeNotices: asked,
          },
        });
      const more = asked.need - state.reserved;
      state.reserved += more;
      state.free -= more;
      state.lasting -= more;
    }
    await state.hold;
    const attempt = own.length + 1;
    const added = state.adds ?? "0.00";
    const moved = { added, pending: added };
    state.standing = {
      pending: added,
      settled: false,
      view: null,
      link: null,
    };
    state.judge = { ...state.judge, judged: state.judge.judged + 1 };
    state.judgments.unshift({
      attempt,
      at: new Date().toISOString(),
      input: body.input,
      message: `记下了：${body.input}`,
      moved: { ...moved, settled: false },
    });
    return route.fulfill({
      json: {
        result: "judged",
        message: `记下了：${body.input}`,
        moved,
        view: null,
        attemptCooldown: {
          revision: state.submissions.length,
          serverTime: Date.now(),
          nextAllowedAt: Date.now() + 500,
        },
      } satisfies ClaimResult,
    });
  });
  return state;
}

const record = (page: Page) =>
  page.locator(".glass-pop").getByRole("region", { name: "我的记录" });

/** 我的记录 on the page: there once their part is read. */
const onPage = (page: Page) => page.locator("[data-hb-part=my-judgments]");

/** Opens the 指令框 in this 红包 and submits. */
async function submit(page: Page, input: string) {
  if (!(await omniboxInput(page).isVisible()))
    await page.locator("[data-hb-part=seal] button").click();
  await omniboxInput(page).fill(input);
  await page.keyboard.press("Enter");
}

/** Opens its 附带网页, allowed to submit, and hands back its frame. */
async function openGame(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().grantPermissions(["local-network-access"]);
  await page.addInitScript(
    ([allowed]) => {
      localStorage.setItem(
        "hb.page-sites",
        JSON.stringify(["game.example.com"]),
      );
      localStorage.setItem("hb.page-submit", JSON.stringify([allowed]));
    },
    [`${viewer.id} ${id} https://game.example.com`],
  );
  await page.context().route("https://game.example.com/**", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><title>少数决</title><h1>少数决</h1><script src="${new URL(page.url()).origin}/sdk/v1.js"></script>`,
    }),
  );
  await openApp(page, path);
  await page.locator("#page-button").click();
  await expect(
    page
      .frameLocator("iframe[title='game.example.com 的网页']")
      .getByRole("heading", { name: title }),
  ).toBeVisible();
  const frame = page.frame({ url: gameUrl });
  if (!frame) throw new Error("GAME_FRAME_MISSING");
  await frame.waitForFunction(() => "hb" in window);
  type Hb = {
    submit(input: string): Promise<unknown>;
    mine(): Promise<unknown>;
    view(): Promise<unknown>;
    me(): Promise<unknown>;
    reserve(count: number): Promise<unknown>;
    reminders(): Promise<unknown>;
    remind(key: string | string[], on?: boolean): Promise<unknown>;
  };
  return {
    submit: (input: string) =>
      frame.evaluate(
        (text) => (window as unknown as { hb: Hb }).hb.submit(text),
        input,
      ),
    mine: () =>
      frame.evaluate(() => (window as unknown as { hb: Hb }).hb.mine()),
    view: () =>
      frame.evaluate(() => (window as unknown as { hb: Hb }).hb.view()),
    me: () => frame.evaluate(() => (window as unknown as { hb: Hb }).hb.me()),
    // As from a press in the page: Playwright's evaluate has one.
    reserve: (count: number) =>
      frame.evaluate(
        (wanted) => (window as unknown as { hb: Hb }).hb.reserve(wanted),
        count,
      ),
    reminders: () =>
      frame.evaluate(() => (window as unknown as { hb: Hb }).hb.reminders()),
    remind: (key: string | string[], on = true) =>
      frame.evaluate(
        ([name, turn]) =>
          (window as unknown as { hb: Hb }).hb.remind(name, turn),
        [key, on] as const,
      ),
  };
}

test.describe("判定器微通知", () => {
  test("够：先说要预留几条；提交后弹窗点一次就预留并提交，同一次提交；之后再提交不再问", async ({
    page,
  }) => {
    let release = () => {};
    const state = await mockWakeHongbao(page, {
      hold: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    await openApp(page, path);
    const before = page.locator("[data-hb-part=judge-notices]");
    await expect(before).toHaveText(said);
    await submit(page, "左");
    const dialog = page.getByRole("dialog", { name: "预留 2 条微通知" });
    await expect(dialog).toContainText(
      "这个红包有新消息时私信你，每次用 1 条。不预留就不能参加。",
    );
    await expect(dialog).toContainText("你有 3 条可用。");
    // Nothing is judged while they are asked: it waits in the box.
    expect(state.submissions).toHaveLength(1);
    expect(state.submissions[0]).not.toHaveProperty("notices");
    await expect(omniboxInput(page)).toHaveValue("左");
    await expect(record(page)).toHaveCount(0);
    await dialog.getByRole("button", { name: "预留 2 条并提交" }).click();
    const sending = dialog.getByRole("button", { name: "正在提交…" });
    await expect(sending).toHaveAttribute("aria-disabled", "true");
    await sending.click({ force: true });
    release();
    await expect(dialog).toBeHidden();
    await expect(record(page)).toContainText("记下了：左");
    await expect(omniboxInput(page)).toHaveValue("");
    expect(state.submissions).toHaveLength(2);
    expect(state.submissions[1]).toEqual({
      ...state.submissions[0],
      notices: 2,
    });
    expect(state.reserved).toBe(2);
    // Once judged, neither said nor asked.
    await expect(before).toHaveCount(0);
    await page.waitForTimeout(600);
    await submit(page, "右");
    await expect(record(page)).toContainText("记下了：右");
    await expect(dialog).toBeHidden();
    expect(state.submissions).toHaveLength(3);
  });

  test("不够：只能去小程序增加，加一条数一条，够了自己预留并提交", async ({
    page,
  }) => {
    // One of the two they have is too close to its end for this.
    const state = await mockWakeHongbao(page, {
      free: 1,
      lasting: 0,
    });
    await openApp(page, path);
    await submit(page, "左");
    const dialog = page.getByRole("dialog", { name: /还差 \d 条微通知/ });
    await expect(dialog).toHaveAccessibleName("还差 2 条微通知");
    await expect(dialog).toContainText("参加要预留 2 条，不够就不能参加。");
    await expect(dialog).toContainText("点同意，加够 2 条。");
    await expect(dialog).toContainText(
      "你可用的微通知里有 1 条不到 7 天就会过期，这次用不上。",
    );
    await expect(dialog.getByRole("button")).toHaveText(["先不要"]);
    await expect(
      dialog.getByRole("link", { name: "去小程序增加" }),
    ).toHaveAttribute(
      "href",
      `https://linux.do/apps/01a19ba5-b9d2-766f-9fb9-b7eddc10e0c7?embed_mode=true&hb=${id}&page=notice&for=judge&n=2`,
    );
    const back = () =>
      page.evaluate(() => window.dispatchEvent(new Event("focus")));
    // Added there for this 红包, each is set aside for it at once.
    state.reserved += 1;
    await back();
    await expect(dialog).toHaveAccessibleName("还差 1 条微通知");
    await expect(dialog).toContainText(
      "你可用的微通知里有 1 条不到 7 天就会过期，这次用不上。",
    );
    expect(state.submissions).toHaveLength(1);
    // The next on a phone beside this page: read while it is in sight.
    state.reserved += 1;
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(record(page)).toContainText("记下了：左");
    expect(state.submissions).toHaveLength(2);
    expect(state.submissions[1]).toEqual({
      ...state.submissions[0],
      notices: 2,
    });
  });

  test("关掉：没有提交，输入还在；再提交再问", async ({ page }) => {
    const state = await mockWakeHongbao(page);
    await openApp(page, path);
    await submit(page, "左");
    const dialog = page.getByRole("dialog", { name: "预留 2 条微通知" });
    await dialog.getByRole("button", { name: "先不要" }).click();
    await expect(dialog).toBeHidden();
    await expect(omniboxInput(page)).toHaveValue("左");
    await expect(
      page.getByText("没有预留微通知，这次没有提交。").first(),
    ).toBeVisible();
    expect(state.judgments).toEqual([]);
    expect(state.reserved).toBe(0);
    // Pressed again, it is asked again; Esc closes it the same way.
    await omniboxInput(page).focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(omniboxInput(page)).toHaveValue("左");
    expect(state.judgments).toEqual([]);
    expect(state.submissions.every((sent) => !sent.notices)).toBe(true);
  });

  test("已经替这个红包预留过：不再问，直接提交", async ({ page }) => {
    const state = await mockWakeHongbao(page, {
      free: 0,
      lasting: 0,
      reserved: 2,
    });
    await openApp(page, path);
    await submit(page, "左");
    await expect(record(page)).toContainText("记下了：左");
    await expect(page.getByRole("dialog", { name: /微通知/ })).toHaveCount(0);
    expect(state.submissions).toHaveLength(1);
  });

  test("已经参加、一条都没预留：红包页说有新消息时不会私信，点一次预留；没有能用的去小程序增加，加好自己预留", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, { ...joined(), free: 1 });
    await openApp(page, path);
    const watch = page.locator("[data-hb-part=judge-watch]");
    await expect(watch).toContainText(none);
    let go = () => {};
    state.hold = new Promise((resolve) => {
      go = resolve;
    });
    await watch.getByRole("button", { name: "预留 1 条" }).click();
    await expect(watch.getByRole("button")).toHaveText("正在预留…");
    go();
    await expect(watch).toContainText(one);
    await expect(watch.getByRole("button")).toHaveText("再加 1 条");

    state.reserved = 0;
    await openApp(page, path);
    await watch.getByRole("button", { name: "预留 1 条" }).click();
    const dialog = page.getByRole("dialog", { name: "还差 1 条微通知" });
    await expect(dialog).toContainText(
      "这个红包有新消息时，社区会私信你，用 1 条。",
    );
    await expect(
      dialog.getByRole("link", { name: "打开小程序" }),
    ).toHaveAttribute("href", /for=judge/);
    // Added in the 小程序, where it is set aside at once.
    state.reserved = 1;
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(watch).toContainText(one);
  });

  test("留在页面上：到点以后数几次，那一条用掉了就说没有预留", async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 2,
      reserved: 1,
    });
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 20_000).toISOString(),
    };
    await openApp(page, path);
    const watch = page.locator("[data-hb-part=judge-watch]");
    await expect(watch).toContainText(one);
    // Its time came: the page has the next one before the message is sent.
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const { pageReads } = state;
    await page.clock.fastForward(21_000);
    await expect.poll(() => state.pageReads).toBeGreaterThan(pageReads);
    const before = state.reads;
    await page.clock.fastForward(4_000);
    await expect.poll(() => state.reads).toBe(before + 1);
    await expect(watch).toContainText(one);
    state.reserved = 0;
    await page.clock.fastForward(12_000);
    await expect(watch).toContainText(none);
    // The clock is held, and with it the old words on their way out.
    await expect(watch.getByRole("button")).toContainText("预留 1 条");
    // A few times, and no more until the next.
    await page.clock.fastForward(60_000);
    await page.clock.fastForward(80_000);
    await expect.poll(() => state.reads).toBe(before + 4);
    await page.clock.fastForward(200_000);
    expect(state.reads).toBe(before + 4);
  });

  test("判定器一直没发过微通知：每次定时更新后只看一次；从某一次开始发了，马上写出来", async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 1,
      quiet: true,
    });
    const wakeIn = (seconds: number) => {
      state.judge = {
        ...state.judge,
        wakeAt: new Date(Date.now() + seconds * 1_000).toISOString(),
      };
    };
    const pass = async (seconds: number) => {
      const { pageReads } = state;
      await page.clock.fastForward(seconds * 1_000);
      await expect.poll(() => state.pageReads).toBeGreaterThan(pageReads);
    };
    wakeIn(20);
    await openApp(page, path);
    const watch = page.locator("[data-hb-part=judge-watch]");
    await expect(onPage(page)).toContainText("记下了");
    wakeIn(300);
    await pass(21);
    const before = state.reads;
    await page.clock.fastForward(4_000);
    await expect.poll(() => state.reads).toBe(before + 1);
    await page.clock.fastForward(100_000);
    await page.clock.fastForward(40_000);
    await page.waitForTimeout(300);
    expect(state.reads).toBe(before + 1);
    await expect(watch).toBeHidden();

    state.quiet = false;
    wakeIn(86_400);
    await pass(160);
    await page.clock.fastForward(4_000);
    await expect(watch).toContainText(none);
    await expect(watch.getByRole("button")).toHaveText("预留 1 条");
  });

  test("只用键盘预留：焦点留在按钮上，能接着加，读屏听得到变成几条；从小程序加完弹窗自己关掉也一样", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, { ...joined(), free: 2 });
    await openApp(page, path);
    const watch = page.locator("[data-hb-part=judge-watch]");
    const line = watch.getByRole("status").filter({ hasText: /预留/ });
    await expect(line).toHaveText(none);
    await watch.getByRole("button", { name: "预留 1 条" }).focus();
    await page.keyboard.press("Enter");
    await expect(line).toHaveText(one);
    const more = watch.getByRole("button", { name: "再加 1 条" });
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(line).toHaveText(some(2));
    await expect(more).toBeFocused();

    state.free = 0;
    state.reserved = 0;
    await openApp(page, path);
    await watch.getByRole("button", { name: "预留 1 条" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "还差 1 条微通知" });
    await expect(dialog).toBeVisible();
    state.reserved = 1;
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(line).toHaveText(one);
    await expect(more).toBeFocused();
  });

  test("想多留几条：一条条加，按下去时按钮说正在预留；够 120 条就不能再加；不够的去小程序，写一共要几条", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 1,
      reserved: 118,
    });
    await openApp(page, path);
    const watch = page.locator("[data-hb-part=judge-watch]");
    await expect(watch).toContainText(some(118));
    const more = watch.getByRole("button");
    let go = () => {};
    state.hold = new Promise((resolve) => {
      go = resolve;
    });
    await more.click();
    await expect(more).toHaveText("正在预留…");
    await expect(more).toHaveAttribute("aria-disabled", "true");
    go();
    await expect(watch).toContainText(some(119));

    await more.click();
    const dialog = page.getByRole("dialog", { name: "还差 1 条微通知" });
    await expect(
      dialog.getByRole("link", { name: "打开小程序" }),
    ).toHaveAttribute("href", /for=judge.*n%3D120|for%3Djudge.*n%3D120|n=120/);
    state.free = 1;
    await expect(dialog).toBeHidden({ timeout: 10_000 });
    await expect(watch).toContainText("已预留 120 条，最多这么多");
    await expect(more).toHaveAttribute("aria-disabled", "true");
    const { reads } = state;
    await more.click({ force: true });
    await page.waitForTimeout(300);
    expect(state.reads).toBe(reads);
  });

  test("附带网页要预留或打开提醒，还没参加过：不问，回 not_joined", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, { free: 3 });
    const game = await openGame(page);
    expect(await game.reserve(2)).toEqual({
      reserved: false,
      reason: "not_joined",
    });
    expect(await game.reminders()).toEqual([]);
    expect(await game.remind("last")).toEqual({
      saved: false,
      reason: "not_joined",
    });
    expect(await game.me()).toMatchObject({ notices: null, timers: [] });
    await expect(page.getByRole("dialog", { name: /微通知/ })).toBeHidden();
    expect(state.reserved).toBe(0);
  });

  test("附带网页要多留几条：够就弹窗点一次；关掉就是没预留；不够去小程序加，够了自己预留；hb.me() 看得到几条", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, { ...joined(), free: 3 });
    const game = await openGame(page);
    await expect
      .poll(() => game.me())
      .toMatchObject({ pending: "0.00", notices: 0 });
    const dialog = page.getByRole("dialog", { name: "预留 2 条微通知" });
    const closed = game.reserve(2);
    await expect(dialog).toContainText(
      "这个红包有新消息时私信你，每次用 1 条。",
    );
    await dialog.getByRole("button", { name: "先不要" }).click();
    expect(await closed).toEqual({ reserved: false, reason: "notices" });
    // Closed only just now: nothing opens, and it is not said to be closed.
    expect(await game.reserve(2)).toEqual({ reserved: false, reason: "busy" });
    expect(state.reserved).toBe(0);

    await page.waitForTimeout(800);
    const agreed = game.reserve(2);
    await dialog.getByRole("button", { name: "预留 2 条" }).click();
    expect(await agreed).toEqual({ reserved: true, notices: 2 });
    await expect.poll(() => game.me()).toMatchObject({ notices: 2 });
    // As many already: nothing is asked.
    expect(await game.reserve(1)).toEqual({ reserved: true, notices: 2 });

    // On top of those: 再预留.
    const again = game.reserve(3);
    const more = page.getByRole("dialog", { name: "再预留 1 条微通知" });
    await expect(more).toContainText("加上已预留的 2 条，一共 3 条。");
    await more.getByRole("button", { name: "再预留 1 条" }).click();
    expect(await again).toEqual({ reserved: true, notices: 3 });

    // None 可用, two missing of five.
    const filling = game.reserve(5);
    const short = page.getByRole("dialog", { name: "还差 2 条微通知" });
    await expect(short).toContainText("加上已预留的 3 条，一共 5 条。");
    await expect(short).toContainText("加够以后，这里会自动预留。");
    state.free = 3;
    expect(await filling).toEqual({ reserved: true, notices: 5 });
    await expect(short).toBeHidden();
    await expect.poll(() => game.me()).toMatchObject({ notices: 5 });
    expect(state.submissions).toHaveLength(0);
  });

  const lastDay = {
    key: "last",
    at: Date.now() + 3 * 3_600_000,
    title: "最后一天",
    message: "还剩 3 次挖矿没用。",
    on: false,
  };

  test("附带网页打开一条提醒：要预留就弹窗点一次；关掉弹窗就没打开；不够去小程序加，够了自己打开；预留过的直接打开", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, { ...joined(), free: 1 });
    state.judge = { ...state.judge, hooks: true, joins: true };
    delete state.judge.wakeAt;
    const early = {
      key: "early",
      at: lastDay.at - 3_600_000,
      title: "体力回满",
      message: "体力满了，可以再挖。",
      on: false,
    };
    state.reminders = [early, { ...lastDay }];
    const game = await openGame(page);
    await expect.poll(() => game.me()).toMatchObject({ pending: "0.00" });
    expect(await game.reminders()).toEqual([early, lastDay]);

    const dialog = page.getByRole("dialog", {
      name: "打开提醒，预留 1 条微通知",
    });
    const closed = game.remind("last");
    await expect(dialog).toContainText(
      "到时间私信你，每条提醒用 1 条微通知。最后一天",
    );
    await expect(dialog).toContainText("你有 1 条可用。");
    await page.waitForTimeout(400);
    await shot(page, "remind-ask");
    await dialog.getByRole("button", { name: "先不要" }).click();
    expect(await closed).toEqual({
      saved: false,
      reason: "notices",
      missing: 1,
    });
    expect(state.reserved).toBe(0);

    await page.waitForTimeout(800);
    const agreed = game.remind("last");
    await dialog.getByRole("button", { name: "预留 1 条并打开" }).click();
    expect(await agreed).toEqual({ saved: true, on: true });
    await expect(dialog).toBeHidden();
    expect(state.reserved).toBe(1);

    // One more takes one more, and none is left: on as soon as it is there.
    const filling = game.remind("early");
    const short = page.getByRole("dialog", {
      name: "打开提醒，还差 1 条微通知",
    });
    await expect(short).toContainText(
      "到时间私信你，每条提醒用 1 条微通知。打开后共 2 条提醒，已预留 1 条，还差 1 条。体力回满",
    );
    await expect(short).toContainText("加够以后，这里会自动预留，打开提醒。");
    await expect(
      short.getByRole("link", { name: "去小程序增加" }),
    ).toHaveAttribute("href", /&for=judge&n=2$/);
    await page.waitForTimeout(400);
    await shot(page, "remind-short");
    state.free = 1;
    expect(await filling).toEqual({ saved: true, on: true });
    await expect(short).toBeHidden();
    expect(state.reminders.map(({ on }) => on)).toEqual([true, true]);

    // Off, what it had stays set aside: on again, nothing is asked.
    expect(await game.remind("early", false)).toEqual({
      saved: true,
      on: false,
    });
    expect(await game.remind("early")).toEqual({ saved: true, on: true });
    expect(await game.remind("gone")).toEqual({
      saved: false,
      reason: "gone",
    });

    // Several together: one window for all of them, all of them or none.
    expect(await game.remind(["early", "last"], false)).toEqual({
      saved: true,
      on: false,
    });
    state.reserved = 0;
    state.free = 3;
    const both = page.getByRole("dialog", {
      name: "打开提醒，预留 2 条微通知",
    });
    const several = game.remind(["early", "last", "gone"]);
    await expect(both).toContainText("每条提醒用 1 条微通知。");
    await expect(both.getByRole("listitem")).toHaveText([
      /^体力回满/,
      /^最后一天/,
    ]);
    await page.waitForTimeout(400);
    await shot(page, "remind-several");
    await both.getByRole("button", { name: "预留 2 条并打开" }).click();
    expect(await several).toEqual({ saved: true, on: true });
    expect(state.reminders.map(({ on }) => on)).toEqual([true, true]);
    expect(state.reserved).toBe(2);
  });

  test("弹窗开着时最近的一条已经到点：先打开的是它后面的几条，一条不少", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, {
      ...joined(),
      reserved: 0,
      free: 2,
    });
    state.judge = { ...state.judge, hooks: true, joins: true };
    delete state.judge.wakeAt;
    const soon = Date.now() + 8_000;
    state.reminders = Array.from({ length: 5 }, (_, index) => ({
      key: `r${index + 1}`,
      at: index === 0 ? soon : lastDay.at + index * 1_800_000,
      title: `第 ${index + 1} 回合`,
      message: `第 ${index + 1} 回合快开始了。`,
      on: false,
    }));
    const game = await openGame(page);
    await expect.poll(() => game.me()).toMatchObject({ pending: "0.00" });
    const all = game.remind(state.reminders.map(({ key }) => key));
    const first = page.getByRole("button", { name: "先打开这 2 条" });
    await expect(first).toBeVisible();
    await page.waitForTimeout(Math.max(0, soon - Date.now()) + 100);
    await first.click();
    expect(await all).toMatchObject({ saved: true, on: true, missing: 2 });
    expect(
      state.reminders.filter(({ on }) => on).map(({ key }) => key),
    ).toEqual(["r2", "r3"]);
  });

  test("这台手机的时钟快几分钟：最近的一条其实还没到点，照样先打开它", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, {
      ...joined(),
      reserved: 0,
      free: 2,
      behind: 10 * 60_000,
    });
    state.judge = { ...state.judge, hooks: true, joins: true };
    delete state.judge.wakeAt;
    state.reminders = Array.from({ length: 5 }, (_, index) => ({
      key: `r${index + 1}`,
      at: index === 0 ? Date.now() - 300_000 : lastDay.at + index * 1_800_000,
      title: `第 ${index + 1} 回合`,
      message: `第 ${index + 1} 回合快开始了。`,
      on: false,
    }));
    const game = await openGame(page);
    await expect.poll(() => game.me()).toMatchObject({ pending: "0.00" });
    const all = game.remind(state.reminders.map(({ key }) => key));
    await page.getByRole("button", { name: "先打开这 2 条" }).click();
    expect(await all).toMatchObject({ saved: true, on: true, missing: 3 });
    expect(
      state.reminders.filter(({ on }) => on).map(({ key }) => key),
    ).toEqual(["r1", "r2"]);
  });

  test("附带网页一次打开很多条提醒：不够时能先打开最近的几条，加了几条就跟着变；网页拿到还差几条", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, {
      ...joined(),
      reserved: 2,
      free: 11,
    });
    state.judge = { ...state.judge, hooks: true, joins: true };
    delete state.judge.wakeAt;
    state.reminders = Array.from({ length: 55 }, (_, index) => ({
      key: `r${index + 1}`,
      at: lastDay.at + index * 1_800_000,
      title: `第 ${index + 1} 回合`,
      message: `第 ${index + 1} 回合快开始了。`,
      on: index < 2,
    }));
    const game = await openGame(page);
    await expect.poll(() => game.me()).toMatchObject({ pending: "0.00" });
    const all = game.remind(state.reminders.map(({ key }) => key));
    const dialog = page.getByRole("dialog", {
      name: "打开提醒，还差 42 条微通知",
    });
    await expect(dialog).toContainText(
      "打开后共 55 条提醒，已预留 2 条，你有 11 条可用，还差 42 条。第 3 回合",
    );
    await expect(dialog).toContainText("还有 48 条现在够打开最近的 11 条");
    await expect(
      dialog.getByRole("link", { name: "去小程序增加" }),
    ).toHaveAttribute("href", /&for=judge&n=55$/);
    await expect(
      dialog.getByRole("button", { name: "先打开这 11 条" }),
    ).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, "remind-first");
    // One more, added in the 小程序 meanwhile.
    state.free = 12;
    await page
      .getByRole("button", { name: "先打开这 12 条" })
      .click({ timeout: 15_000 });
    expect(await all).toEqual({ saved: true, on: true, missing: 41 });
    await expect(page.getByRole("dialog", { name: /^打开提醒/ })).toBeHidden();
    expect(state.reminders.map(({ on }) => on)).toEqual(
      state.reminders.map((_, index) => index < 14),
    );
    expect([state.reserved, state.free]).toEqual([14, 0]);

    // With none at all, there is nothing to turn on first.
    await page.waitForTimeout(800);
    const rest = game.remind(["r20", "r21"]);
    const none = page.getByRole("dialog", {
      name: "打开提醒，还差 2 条微通知",
    });
    await expect(none).toBeVisible();
    await expect(none.getByRole("button", { name: /^先打开这/ })).toHaveCount(
      0,
    );
    await none.getByRole("button", { name: "先不要" }).click();
    expect(await rest).toEqual({
      saved: false,
      reason: "notices",
      missing: 2,
    });
  });

  test("判定器给自己定的时间：红包页写“你的记录下次更新”，附带网页从 hb.me() 拿到", async ({
    page,
  }) => {
    const at = Date.now() + 2 * 3_600_000;
    const state = await mockWakeHongbao(page, joined());
    state.judge = { ...state.judge, hooks: true };
    delete state.judge.wakeAt;
    if (!state.standing) throw new Error("STANDING_MISSING");
    state.standing.timers = [
      { key: "energy", at },
      { key: "late", at: at + 3_600_000 },
    ];
    const game = await openGame(page);
    await expect
      .poll(() => game.me())
      .toMatchObject({
        timers: [
          { key: "energy", at },
          { key: "late", at: at + 3_600_000 },
        ],
      });
    const own = page.locator("[data-hb-part=own-next]");
    await expect(own).toContainText(
      /你的记录下次更新 .+ · 还有 0[12]:\d\d:\d\d/,
    );
    await expect(page.getByText(none)).toHaveCount(0);
    await page.waitForTimeout(1200);
    await shot(page, "own-next");
  });

  test("你的记录下次更新到了说正在更新，过后自己读一次，换成再下一次", async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mockWakeHongbao(page, joined());
    state.judge = { ...state.judge, hooks: true };
    delete state.judge.wakeAt;
    const timers = [{ key: "energy", at: Date.now() + 60_000 }];
    if (state.standing) state.standing = { ...state.standing, timers };
    await openApp(page, path);
    const own = page.locator("[data-hb-part=own-next]");
    await expect(own).toContainText(/你的记录下次更新 .+ · 还有 00:/);
    await page.clock.fastForward(60_000);
    await expect(own).toContainText("时间到了，正在更新…");
    if (state.standing)
      state.standing = {
        ...state.standing,
        timers: [{ key: "energy", at: Date.now() + 3 * 3_600_000 }],
      };
    await page.clock.fastForward(70_000);
    await expect(own).toContainText(/你的记录下次更新 .+ · 还有 02:/);
  });

  test("附带网页要预留，条数还在读：弹窗先出来，这时点了不算；点网页那一半不关，动一下；Esc 是先不要", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, { ...joined(), free: 3 });
    const game = await openGame(page);
    await expect.poll(() => game.me()).toMatchObject({ notices: 0 });
    let read = () => {};
    state.hold = new Promise((resolve) => {
      read = resolve;
    });
    const asked = game.reserve(2);
    const dialog = page.getByRole("dialog", { name: "预留 2 条微通知" });
    await expect(dialog).toContainText("正在查你有几条可用…");
    await expect(dialog).toContainText("不预留也能接着玩，只是收不到私信。");
    const wait = dialog.getByRole("button", { name: "正在读取…" });
    await expect(wait).toHaveAttribute("data-disabled", "true");
    await page.waitForTimeout(700);
    await wait.click({ force: true });
    // In its place by now, no longer sliding in.
    const frame = await page
      .locator("iframe[title='game.example.com 的网页']")
      .boundingBox();
    if (!frame) throw new Error("GAME_FRAME_MISSING");
    // Too short to be caught by looking: heard as it starts.
    const heard = await dialog.evaluateHandle((element) => {
      const names: string[] = [];
      element.addEventListener("animationstart", (event) =>
        names.push((event as AnimationEvent).animationName),
      );
      return names;
    });
    await page.mouse.click(
      frame.x + frame.width / 2,
      frame.y + frame.height / 2,
    );
    await expect
      .poll(async () => (await heard.jsonValue()).join())
      .toContain("hb-dialog-nudge");
    await expect(dialog).toBeVisible();
    read();
    state.hold = undefined;
    await expect(dialog).toContainText("你有 3 条可用。");
    await expect(
      dialog.getByRole("button", { name: "预留 2 条" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await dialog.press("Escape");
    expect(await asked).toEqual({ reserved: false, reason: "notices" });
    await expect(dialog).toBeHidden();
    expect(state.reserved).toBe(0);
  });

  test("弹窗刚弹出来，窗口就变窄（旁边打开了网页）：弹窗照样到位，不停在半路", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await mockWakeHongbao(page, { free: 3 });
    await openApp(page, path);
    await submit(page, "左");
    const dialog = page.getByRole("dialog", { name: "预留 2 条微通知" });
    await dialog.waitFor({ state: "attached" });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dialog).toHaveCSS("transform", "none");
    await expect
      .poll(async () => {
        const box = await dialog.boundingBox();
        return box && [box.x, box.width];
      })
      .toEqual([8, 374]);
  });

  test("判定器暂停了：不说第一次提交要预留，也不劝参加了的再预留", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page);
    state.judge = { ...state.judge, paused: true, pausedByWake: true };
    await openApp(page, path);
    const hint = page.locator("[data-hb-part=hint]");
    await expect(hint).toContainText("判定器出错，暂停领取");
    await expect(page.getByText(/预留/)).toHaveCount(0);
    Object.assign(state, joined());
    await openApp(page, path);
    await expect(onPage(page)).toContainText("记下了");
    await expect(page.getByText(/预留/)).toHaveCount(0);
  });

  test("判定器没要微通知：红包页不说，提交不问", async ({ page }) => {
    const state = await mockWakeHongbao(page);
    state.judge = { ...state.judge, notices: undefined, wakeAt: undefined };
    await openApp(page, path);
    await submit(page, "左");
    await expect(record(page)).toContainText("记下了：左");
    await expect(page.getByText(/预留/)).toHaveCount(0);
    await expect(page.getByText(/到点/)).toHaveCount(0);
    expect(state.submissions).toHaveLength(1);
    expect(state.reads).toBe(0);
  });

  test("附带网页：关掉时 hb.submit() 拿到 notices，预留了就判定；定时更新时是 try_later 和原因", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page);
    state.judgments.push({
      attempt: 1,
      at: minutesAgo(1),
      wake: true,
      message: "第 1 轮揭晓：你留下了",
    });
    const game = await openGame(page);
    const dialog = page.getByRole("dialog", { name: "预留 2 条微通知" });
    const closed = game.submit("左");
    await dialog.getByRole("button", { name: "先不要" }).click();
    expect(await closed).toEqual({ judged: false, reason: "notices" });
    expect(state.reserved).toBe(0);

    // Not in the same moment: that would be a page asking in a loop.
    await page.waitForTimeout(800);
    state.waking = true;
    expect(await game.submit("左")).toEqual({
      judged: false,
      reason: "try_later",
      message: waking,
    });
    state.waking = false;

    const judged = game.submit("左");
    await dialog.getByRole("button", { name: "预留 2 条并提交" }).click();
    expect(await judged).toMatchObject({ judged: true, reply: "记下了：左" });
    await expect(dialog).toBeHidden();
    // 定时更新 among hb.mine(): nobody's submission.
    expect(await game.mine()).toMatchObject({
      total: 2,
      items: [
        { n: 1, input: "左" },
        { n: 1, wake: true, claimed: false, reply: "第 1 轮揭晓：你留下了" },
      ],
    });
  });

  test("通知页：替判定器预留的写着是哪个红包有新消息时通知，能取消预留", async ({
    page,
  }) => {
    await mockWakeHongbao(page, { free: 3, reserved: 4 });
    await openApp(page, "/notifications");
    const row = page.getByRole("listitem").filter({ hasText: title });
    await expect(row).toContainText("“少数决”有新消息时通知");
    await expect(row).toContainText("4 条");
    await expect(row.getByRole("button", { name: /取消预留/ })).toBeVisible();
  });

  test("手机宽度：弹窗在屏幕里，字和按钮都放得下", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await mockWakeHongbao(page, { free: 0, lasting: 0 });
    await openApp(page, path);
    await submit(page, "左");
    const dialog = page.getByRole("dialog", { name: "还差 2 条微通知" });
    await expect(dialog).toBeVisible();
    const link = dialog.getByRole("link", { name: "去小程序增加" });
    await expect(link).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "先不要" })).toBeInViewport(
      { ratio: 1 },
    );
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  });
});

test.describe("定时更新", () => {
  test("正在更新时提交：说稍后再试，输入还在，没有要确认的提交", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, { waking: true });
    await openApp(page, path);
    await submit(page, "左");
    await expect(page.getByText(waking).first()).toBeVisible();
    await expect(omniboxInput(page)).toHaveValue("左");
    state.waking = false;
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("dialog", { name: "预留 2 条微通知" }),
    ).toBeVisible();
    // A new submission: the first is known not to have been judged.
    expect(state.submissions[1]?.submissionId).not.toBe(
      state.submissions[0]?.submissionId,
    );
  });

  test("红包状态里写下次更新，过了时间说正在更新，跑完换成下一次；我的记录里定时更新是一行", async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mockWakeHongbao(page);
    const soon = new Date(Date.now() + 55_000).toISOString();
    state.judge = { ...state.judge, wakeAt: soon };
    state.standing = {
      pending: "0.30",
      settled: false,
      view: null,
      link: null,
    };
    state.judgments = [
      {
        attempt: 2,
        at: minutesAgo(1),
        wake: true,
        message: "第 2 轮揭晓：你留下了",
        moved: { added: "0.30", pending: "0.30", settled: false },
      },
      { attempt: 1, at: minutesAgo(3), wake: true, message: "别忘了选" },
      {
        attempt: 1,
        at: minutesAgo(5),
        input: "左",
        moved: { added: "0.00", pending: "0.00", settled: false },
      },
    ];
    await openApp(page, path);
    const board = page.locator("[data-hb-part=judge-board]");
    await expect(board).toContainText("红包状态");
    await expect(board).toContainText(/下次更新 .+ · 还有 00:00:\d\d/);
    const rows = page
      .locator("[data-hb-part=my-judgments]")
      .getByRole("listitem");
    await expect(rows.nth(0)).toContainText("定时更新 · ");
    await expect(rows.nth(0)).toContainText("+0.30 → 0.30");
    await expect(rows.nth(0)).toContainText("第 2 轮揭晓：你留下了");
    // Only told something: news, not a judgment that came to nothing.
    await expect(rows.nth(1)).toContainText("新消息 · ");
    await expect(rows.nth(1)).toContainText("别忘了选");
    await expect(rows.nth(1)).not.toContainText("金额没变");
    await expect(rows.nth(2)).toContainText("左");
    // Someone judged before is not told of what a first submission takes.
    await expect(page.getByText(said)).toHaveCount(0);

    await page.clock.fastForward(56_000);
    await expect(board).toContainText("时间到了，正在更新…");
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    };
    await page.clock.fastForward(31_000);
    await expect(board).toContainText(/下次更新 .+ · 还有 1天/);
  });

  test("实时推送开着的页面，过了时间自己读一次下次什么时候", async ({
    page,
  }) => {
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    const state = await mockWakeHongbao(page);
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 12_000).toISOString(),
    };
    await openApp(page, path);
    const board = page.locator("[data-hb-part=judge-board]");
    await expect(board).toContainText("下次更新");
    const before = state.pageReads;
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    };
    await expect(board).toContainText(/还有 1天/, { timeout: 25_000 });
    expect(state.pageReads).toBe(before + 1);
  });

  test("没有实时推送的页面（没登录的人）放着不动，过了时间也马上读一次，还没揭晓就隔几秒再读", async ({
    page,
  }) => {
    // 22 s until it is due, then two reads: past the usual 30 s on a busy machine.
    test.setTimeout(60_000);
    const state = await mockWakeHongbao(page);
    const due = Date.now() + 22_000;
    state.judge = { ...state.judge, wakeAt: new Date(due).toISOString() };
    await openApp(page, path);
    const board = page.locator("[data-hb-part=judge-board]");
    await expect(board).toContainText("下次更新");
    // Nobody at the page: by then it is read every 30 s.
    await expect(board).toContainText("时间到了，正在更新…", {
      timeout: 30_000,
    });
    const before = state.pageReads;
    // It runs late: the first read is of before it.
    await expect
      .poll(() => state.pageReads, { timeout: 6_000 })
      .toBeGreaterThan(before);
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    };
    await expect(board).toContainText(/还有 1天/, { timeout: 8_000 });
  });

  test("暂停领取时不写下次更新", async ({ page }) => {
    const state = await mockWakeHongbao(page);
    await openApp(page, path);
    const board = page.locator("[data-hb-part=judge-board]");
    await expect(board).toContainText("下次更新");
    state.judge = { ...state.judge, paused: true };
    await expect(board).toBeHidden({ timeout: 15_000 });
  });

  test("揭晓以后，首屏先说定时更新对他说的，不再是上一次的选择；再提交就换成新的", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 0,
      reserved: 2,
      standing: {
        pending: "0.00",
        settled: false,
        view: { summary: "第 1 回合你选了“狗”" },
        link: null,
      },
    });
    await openApp(page, path);
    const own = page.locator("[data-hb-part=standing]");
    await expect(own).toContainText("第 1 回合你选了“狗”");
    if (!state.standing) throw new Error("STANDING_MISSING");
    state.standing = {
      ...state.standing,
      said: "你掉了一条命，还剩 1 条。",
    };
    await openApp(page, path);
    await expect(own).toContainText("你掉了一条命，还剩 1 条。");
    await expect(own).not.toContainText("你选了");
    // What they chose since is the newer word.
    await submit(page, "2A");
    await expect(record(page)).toContainText("记下了：2A");
    await page.keyboard.press("Escape");
    await expect(own).not.toContainText("掉了一条命");
    // Nothing of theirs yet: no 待结算 0.00.
    await expect(own).not.toContainText("待结算");
  });

  test("附带网页开着：到点以后让它先演，红包页晚几秒才说结果", async ({
    page,
  }) => {
    const view = (summary: string) => ({
      summary,
      at: new Date().toISOString(),
    });
    const due = (seconds: number) =>
      new Date(Date.now() + seconds * 1_000).toISOString();
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 0,
      reserved: 2,
    });
    const reveal = (round: number) => {
      state.judge = {
        ...state.judge,
        wakeAt: due(round === 1 ? 86_400 : 172_800),
        view: view(`第 ${round + 1} 回合，现在 5 人在玩`),
      };
      if (state.standing)
        state.standing = {
          ...state.standing,
          said: `第 ${round} 回合你掉了一条命`,
        };
    };
    state.judge = {
      ...state.judge,
      wakeAt: due(14),
      view: view("第 1 回合，现在 9 人在玩"),
    };
    const game = await openGame(page);
    const own = page.locator("[data-hb-part=standing]");
    const board = page.locator("[data-hb-part=judge-board]");
    await expect(board).toContainText("第 1 回合，现在 9 人在玩");
    await expect(board).toContainText("正在更新", { timeout: 20_000 });
    reveal(1);
    // The page has it as it comes; the 红包 page beside it says nothing yet.
    await expect
      .poll(() => game.view(), { timeout: 20_000, intervals: [100] })
      .toMatchObject({ summary: "第 2 回合，现在 5 人在玩" });
    await page.waitForTimeout(3_000);
    await expect(board).toContainText("第 1 回合，现在 9 人在玩");
    await expect(board).toContainText("正在更新");
    await expect(own).not.toContainText("掉了一条命");
    await expect(board).toContainText("第 2 回合，现在 5 人在玩");
    await expect(board).toContainText("下次更新");
    await expect(own).toContainText("第 1 回合你掉了一条命");
  });

  test("附带网页开着、等它先演的时候自己提交了：待结算马上跟着变，不等", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 0,
      reserved: 2,
      adds: "0.50",
    });
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 14_000).toISOString(),
    };
    await openGame(page);
    const own = page.locator("[data-hb-part=standing]");
    await expect(onPage(page)).toContainText("记下了");
    await expect(page.locator("[data-hb-part=judge-board]")).toContainText(
      "正在更新",
      { timeout: 20_000 },
    );
    await submit(page, "2A");
    await expect(record(page)).toContainText("记下了：2A");
    await page.keyboard.press("Escape");
    await expect(own).toContainText("0.50", { timeout: 5_000 });
    // One more on its way takes the first one's place: what that came to
    // stays.
    let answer = () => {};
    state.hold = new Promise((done) => {
      answer = done;
    });
    await submit(page, "2B");
    await expect.poll(() => state.submissions.length).toBe(2);
    await page.waitForTimeout(400);
    await expect(own).toContainText("0.50", { timeout: 1 });
    answer();
  });

  test("附带网页开着：我的记录也等它演完，才多出定时更新那一行", async ({
    page,
  }) => {
    const sockets: { send(message: string): void }[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    const wakeAt = Date.now() + 12_000;
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 0,
      reserved: 2,
    });
    state.judge = { ...state.judge, wakeAt: new Date(wakeAt).toISOString() };
    await openGame(page);
    const board = page.locator("[data-hb-part=judge-board]");
    const records = page.locator("[data-hb-part=my-judgments]");
    await expect(records).toContainText("我的记录 · 1 条");
    await expect(board).toContainText("正在更新", { timeout: 20_000 });
    state.judge = {
      ...state.judge,
      wakeAt: new Date(wakeAt + 86_400_000).toISOString(),
    };
    state.judgments.unshift({
      attempt: 1,
      at: new Date().toISOString(),
      wake: true,
      message: "你掉了一条命，还剩 1 条",
    });
    const read = page.waitForResponse(/\/judgments/);
    for (const ws of sockets) ws.send(JSON.stringify({ type: "mine" }));
    await read;
    await page.waitForTimeout(1_500);
    await expect(records).toContainText("我的记录 · 1 条");
    await expect(records).not.toContainText("掉了一条命");
    await expect(records).toContainText("你掉了一条命，还剩 1 条", {
      timeout: 15_000,
    });
    await expect(records).toContainText("我的记录 · 2 条");
  });

  test("附带网页开着、最后一次更新就结束了：等它先演的时候，已判定几次不倒退", async ({
    page,
  }) => {
    const sockets: { send(message: string): void }[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 0,
      reserved: 2,
    });
    state.judge = {
      ...state.judge,
      wakeAt: new Date(Date.now() + 14_000).toISOString(),
    };
    await openGame(page);
    const stats = page.locator("[data-hb-part=stats]");
    const board = page.locator("[data-hb-part=judge-board]");
    await expect(stats).toContainText(/已判定\s*7\s*次/);
    for (const ws of sockets)
      ws.send(JSON.stringify({ type: "judged", count: 9 }));
    await expect(stats).toContainText(/已判定\s*9\s*次/);
    await expect(board).toContainText("正在更新", { timeout: 20_000 });
    const { wakeAt: _ran, ...rest } = state.judge;
    state.judge = { ...rest, judged: 9 };
    state.ended = "judge";
    const reads = state.pageReads;
    await expect
      .poll(() => state.pageReads, { timeout: 20_000 })
      .toBeGreaterThan(reads);
    await page.waitForTimeout(1_500);
    await expect(board).toContainText("正在更新");
    await expect(stats).toContainText(/已判定\s*9\s*次/, { timeout: 1 });
  });

  test("附带网页开着但红包暂停了：过了时间也照常更新，不等网页", async ({
    page,
  }) => {
    const sockets: { send(message: string): void }[] = [];
    await page.routeWebSocket(/\/api\/activities\/[^/]+\/live$/, (ws) => {
      sockets.push(ws);
      ws.onMessage((message) => {
        if (message === "ping") ws.send("pong");
      });
    });
    const wakeAt = Date.now() + 10_000;
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 0,
      reserved: 2,
    });
    state.judge = {
      ...state.judge,
      paused: true,
      wakeAt: new Date(wakeAt).toISOString(),
    };
    await openGame(page);
    const own = page.locator("[data-hb-part=standing]");
    await expect(onPage(page)).toContainText("记下了");
    await page.waitForTimeout(Math.max(0, wakeAt - Date.now()) + 500);
    if (state.standing)
      state.standing = { ...state.standing, said: "暂停时改过" };
    for (const ws of sockets) ws.send(JSON.stringify({ type: "mine" }));
    await expect(own).toContainText("暂停时改过", { timeout: 5_000 });
  });

  test("没收到答复就重试，这回先问微通知，关掉：没有要确认的提交，能改了再交", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page);
    let lost = false;
    await page.route(`**/api/activities/${id}/claim`, async (route) => {
      if (lost) return route.fallback();
      lost = true;
      return route.abort("connectionreset");
    });
    await openApp(page, path);
    await submit(page, "左");
    await expect.poll(() => lost).toBe(true);
    await page.keyboard.press("Escape");
    const seal = page.locator("[data-hb-part=seal] button");
    await seal.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("预留 2 条微通知");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByText("没有预留微通知，这次没有提交。").first(),
    ).toBeVisible();
    const first = state.submissions[0]?.submissionId;
    if (!(await omniboxInput(page).isVisible())) await seal.click();
    await expect(omniboxInput(page)).toBeEditable();
    await omniboxInput(page).fill("右");
    await omniboxInput(page).press("Enter");
    await dialog.getByRole("button", { name: "预留 2 条并提交" }).click();
    await expect.poll(() => state.judgments.length).toBe(1);
    expect(state.judgments[0]?.input).toBe("右");
    expect(state.submissions.at(-1)?.submissionId).not.toBe(first);
  });

  test("指令框开着时刷新：框还是给这个红包的，直接输 2A 就是提交；后退关掉、前进再开也一样", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, {
      ...joined(),
      free: 0,
      reserved: 2,
    });
    await openApp(page, path);
    await page.locator("[data-hb-part=seal] button").click();
    const tag = page.locator("[data-scope-tag=code]");
    await expect(tag).toContainText(title);
    await reloadApp(page);
    await expect(tag).toContainText(title);
    await expect(record(page)).toBeVisible();
    // Typed straight on, nothing pressed first.
    await expect(omniboxInput(page)).toBeFocused();
    await page.keyboard.type("2A");
    await page.keyboard.press("Enter");
    await expect(record(page)).toContainText("记下了：2A");
    expect(state.submissions.map(({ input }) => input)).toEqual(["2A"]);

    await page.goBack();
    await expect(tag).toHaveCount(0);
    await page.goForward();
    await expect(tag).toContainText(title);
  });

  test("指令框去掉作用域以后刷新，不会又回来；旧的历史记录没记着作用域，刷新后框是收起的", async ({
    page,
  }) => {
    await mockWakeHongbao(page, joined());
    await openApp(page, path);
    await page.locator("[data-hb-part=seal] button").click();
    const tag = page.locator("[data-scope-tag=code]");
    await tag.getByRole("button").click();
    await expect(tag).toHaveCount(0);
    await reloadApp(page);
    await expect(omniboxInput(page)).toBeVisible();
    await expect(tag).toHaveCount(0);
    // An entry of before one was kept says only that the box was open:
    // closed, rather than open to a 口令.
    await page.evaluate(() => {
      const { omniScope: _, ...rest } = history.state;
      history.replaceState(rest, "");
    });
    await reloadApp(page);
    await expect(page.locator("[data-hb-part=seal] button")).toBeVisible();
    await expect(omniboxInput(page)).toBeHidden();
  });

  test("提前结束以后，红包状态标明是最后的；判定器自己结束的照旧", async ({
    page,
  }) => {
    const state = await mockWakeHongbao(page, joined());
    state.judge = {
      ...state.judge,
      wakeAt: undefined,
      view: {
        summary: "第 2/4 回合：发 2A 选“甜的”，发 2B 选“咸的”",
        at: minutesAgo(1),
      },
    };
    await openApp(page, path);
    const board = page.locator("[data-hb-part=judge-board]");
    await expect(board.getByRole("heading")).toHaveText("红包状态");
    state.ended = "manual";
    await openApp(page, path);
    await expect(board.getByRole("heading")).toHaveText("最后的状态");
    await expect(board).toContainText("第 2/4 回合");
    state.ended = "judge";
    state.judge = { ...state.judge, endedByCode: true };
    await openApp(page, path);
    await expect(board.getByRole("heading")).toHaveText("红包状态");
  });

  test("还没人领到、有人在参加：参与名单先打开挑战", async ({ page }) => {
    await mockWakeHongbao(page, joined());
    await openApp(page, path);
    await page.locator("#roster-entry").click();
    const roster = page.getByRole("dialog", { name: "参与名单" });
    await expect(roster.getByRole("button", { name: /挑战/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(roster.getByText("还没有人领取。")).toHaveCount(0);
  });
});
