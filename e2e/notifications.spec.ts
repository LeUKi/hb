import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type MiniPool,
  type MiniSettings,
  type MyReminder,
  NOTICE_CATEGORIES,
  type NoticeCategory,
  type NoticeSettingsView,
  type ReminderInput,
  type RemindersView,
  type SquareWatchView,
  type UpdateMiniSettingsInput,
} from "../packages/contracts/src";
import { mockSession, openApp, reloadApp, shot, viewer } from "./support/app";

// 私信通知's settings page (docs/notification-design.md §4).

/** A server that answers only once it is let to. */
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { passed, open };
}

/** What `press` opens. */
async function opened(page: Page, press: () => Promise<void>) {
  const [beside] = await Promise.all([
    page.context().waitForEvent("page"),
    press(),
  ]);
  const url = beside.url();
  const opener = await beside.evaluate(() => window.opener);
  await beside.close();
  return { url, opener };
}

test("私信通知：关掉“领到的奖励发放失败”后发给服务器；微通知有几条、预留在哪都看得到，能取消预留", async ({
  page,
}) => {
  await mockSession(page, viewer);
  const switches = Object.fromEntries(
    NOTICE_CATEGORIES.map((category) => [category, true]),
  ) as Record<NoticeCategory, boolean>;
  const opening = {
    for: { kind: "opening" as const, id: crypto.randomUUID() },
    count: 1,
    title: "周五摸鱼",
  };
  let mini: MiniPool = {
    ready: 5,
    free: 2,
    soonest: Date.now() + 86_400_000,
    reserved: [{ for: { kind: "square" }, count: 2, title: null }, opening],
  };
  const view = (): NoticeSettingsView => ({
    availability: "ok",
    switches,
    groups: { judge: false, points: false },
    recent: [],
    reminders: [],
    mini,
  });
  const sent: { category: string; enabled: boolean }[] = [];
  let refused: string | undefined;
  // What a read is told is what was so when it was asked.
  let late = gate();
  late.open();
  await page.route("**/api/me/notifications**", async (route) => {
    const json = view();
    await late.passed;
    // Given up on meanwhile: nobody to tell.
    await route.fulfill({ json }).catch(() => {});
  });
  const save = gate();
  await page.route("**/api/me/notifications/*", async (route) => {
    const category = new URL(route.request().url()).pathname
      .split("/")
      .at(-1) as NoticeCategory;
    const { enabled } = route.request().postDataJSON() as { enabled: boolean };
    sent.push({ category, enabled });
    if (category === refused) {
      await save.passed;
      return route.fulfill({ status: 503, json: { error: {} } });
    }
    switches[category] = enabled;
    return route.fulfill({ json: view() });
  });
  const released: unknown[] = [];
  const answer = gate();
  await page.route("**/api/me/notifications/release", async (route) => {
    released.push(route.request().postDataJSON());
    await answer.passed;
    // One of these was added in the 小程序 since the page counted.
    mini = { ...mini, free: 5, reserved: released.length > 1 ? [] : [opening] };
    return route.fulfill({ json: { ...view(), released: 2 } });
  });
  await openApp(page, "/notifications");
  const pool = page.locator("section", {
    has: page.getByRole("heading", { name: "微通知" }),
  });
  const fact = (label: string) =>
    pool.locator("dl > div", { hasText: label }).locator("dd");
  await expect(fact("可用")).toHaveText("2 条");
  await expect(fact("已预留")).toHaveText("3 条");
  // One more than there are now.
  await expect(pool.getByRole("link", { name: "增加" })).toHaveAttribute(
    "href",
    "https://linux.do/apps/01a19ba5-b9d2-766f-9fb9-b7eddc10e0c7?embed_mode=true&page=notice&for=any&n=3",
  );
  await expect(pool.getByRole("listitem")).toHaveText([
    /红包广场有新红包\s*2 条/,
    /“周五摸鱼”开放\s*1 条/,
  ]);
  // Pressed again on its way, or another: one answer at a time.
  const [first, second] = await pool.getByRole("listitem").all();
  await first?.getByRole("button", { name: "取消预留" }).click();
  const busy = first?.getByRole("button", { name: "正在取消…" });
  await expect(busy as Locator).toHaveAttribute("aria-disabled", "true");
  await busy?.click({ force: true });
  await second
    ?.getByRole("button", { name: "取消预留" })
    .click({ force: true });
  answer.open();
  await expect(fact("可用")).toHaveText("5 条");
  await expect(pool.getByRole("listitem")).toHaveCount(1);
  await expect(pool.getByText("已取消，2 条恢复可用")).toBeVisible();
  expect(released).toEqual([{ for: { kind: "square" } }]);
  // The last row goes with the button that had the focus; the keyboard
  // moves on.
  await pool.getByRole("button", { name: "取消预留" }).click();
  await expect(pool.getByRole("listitem")).toHaveCount(0);
  await expect(pool.getByRole("link", { name: "增加" })).toBeFocused();
  const claim = page.locator("section", {
    has: page.getByRole("heading", { name: "领红包" }),
  });
  await expect(claim.getByRole("switch")).toHaveCount(2);
  const failed = claim.getByRole("switch", { name: "领到的奖励发放失败" });
  await expect(failed).toHaveAttribute("aria-checked", "true");
  await expect(failed).toHaveAccessibleDescription(
    /；或者系统未能把这份奖励转入你的🐟额；或者 Credit 站拒绝了这笔付款。$/,
  );
  // This press is also what comes back from the small window: the switch as
  // it was read before it does not show over what was saved.
  late = gate();
  // Two more were added there.
  mini = { ...mini, ready: 7, free: 7 };
  const asked = page.waitForRequest("**/api/me/notifications");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await asked;
  await failed.click();
  await expect(failed).toHaveAttribute("aria-checked", "false");
  await expect
    .poll(() => sent)
    .toEqual([{ category: "payout_failed", enabled: false }]);
  late.open();
  await page.waitForTimeout(300);
  await expect(failed).toHaveAttribute("aria-checked", "false");
  await expect(fact("可用")).toHaveText("7 条");
  // Two at once: the one that was not saved goes back alone.
  const other = claim.getByRole("switch").first();
  await expect(other).toHaveAttribute("aria-checked", "true");
  refused = "payout_failed";
  await failed.click();
  await other.click();
  await expect(failed).toHaveAttribute("aria-checked", "true");
  save.open();
  await expect(failed).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => sent.length).toBe(3);
  await expect(other).toHaveAttribute("aria-checked", "false");
  // And says so itself, though another was pressed and saved after it.
  await expect(failed).toHaveAccessibleDescription("没有保存，请稍后再试。");
  await expect(other).not.toHaveAccessibleDescription("没有保存，请稍后再试。");
});

test("给判定器预留的微通知：写着是哪个红包，点名字去红包页，能取消预留", async ({
  page,
}) => {
  await mockSession(page, viewer);
  const id = "11111111-1111-4111-8111-111111111111";
  let mini: MiniPool = {
    ready: 4,
    free: 0,
    soonest: Date.now() + 86_400_000,
    reserved: [{ for: { kind: "judge", id }, count: 4, title: "三国杀" }],
  };
  const view = (): NoticeSettingsView => ({
    availability: "ok",
    switches: Object.fromEntries(
      NOTICE_CATEGORIES.map((category) => [category, true]),
    ) as Record<NoticeCategory, boolean>,
    groups: { judge: false, points: false },
    recent: [],
    reminders: [],
    mini,
  });
  await page.route("**/api/me/notifications", (route) =>
    route.fulfill({ json: view() }),
  );
  let released: unknown;
  await page.route("**/api/me/notifications/release", (route) => {
    released = route.request().postDataJSON();
    mini = { ...mini, free: 4, reserved: [] };
    return route.fulfill({ json: { ...view(), released: 4 } });
  });
  await openApp(page, "/notifications");
  const row = page
    .locator("section", {
      has: page.getByRole("heading", { name: "微通知" }),
    })
    .getByRole("listitem");
  await expect(row).toHaveText(/^“三国杀”有新消息时通知\s*4 条/);
  await expect(row.getByRole("link", { name: "“三国杀”" })).toHaveAttribute(
    "href",
    /^\/%F0%9F%A7%A7\/.+/,
  );
  await row.getByRole("button", { name: "取消预留" }).click();
  await expect(row).toHaveCount(0);
  expect(released).toEqual({ for: { kind: "judge", id } });
});

test("微通知整体关着：不叫人去设只用微通知的那两种；开着才说", async ({
  page,
}) => {
  await mockSession(page, viewer);
  let mini: MiniPool | null = null;
  await page.route("**/api/me/notifications**", (route) =>
    route.fulfill({
      json: {
        availability: "ok",
        switches: Object.fromEntries(
          NOTICE_CATEGORIES.map((category) => [category, true]),
        ) as Record<NoticeCategory, boolean>,
        groups: { judge: false, points: false },
        recent: [],
        reminders: [],
        mini,
      } satisfies NoticeSettingsView,
    }),
  );
  await openApp(page, "/notifications");
  await expect(
    page.getByRole("switch", { name: "领到的奖励发放失败" }),
  ).toBeVisible();
  const said = page.getByText(/红包开放和红包广场的通知另外设置/);
  await expect(said).toHaveCount(0);
  mini = { ready: 0, free: 0, soonest: null, reserved: [] };
  await page.reload();
  await expect(said).toBeVisible();
});

test("红包广场：有新红包时通知我预留微通知，不够时引导去小程序增加，回来就设好", async ({
  page,
}) => {
  await mockSession(page, viewer);
  await page.route("**/api/discovery/activities?**", (route) =>
    route.fulfill({ json: { total: 0, items: [], nextCursor: null } }),
  );
  // As the server counts them.
  let free = 1;
  let reserved = 0;
  let down = false;
  let answer = gate();
  answer.open();
  const asked: number[] = [];
  await page
    .context()
    .route("https://linux.do/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "小程序" }),
    );
  await page.route("**/api/square/watch", async (route) => {
    let short = 0;
    let released: number | undefined;
    if (route.request().method() === "PUT") {
      await answer.passed;
      if (down) return route.fulfill({ status: 503, json: { error: {} } });
      const wanted = (route.request().postDataJSON() as { reserved: number })
        .reserved;
      asked.push(wanted);
      short = Math.max(0, wanted - reserved - free);
      if (!wanted) released = reserved;
      if (!short) {
        free -= wanted - reserved;
        reserved = wanted;
      }
    }
    return route.fulfill({
      json: {
        squareWatch: { watching: reserved > 0, reserved, free },
        waiting: 3 + Number(reserved > 0),
        ...(short ? { short } : {}),
        released,
      } satisfies SquareWatchView,
    });
  });
  await openApp(page, "/square");
  await expect(page.getByText("人在等新红包")).toBeVisible();
  answer = gate();
  await page.getByRole("button", { name: "有新红包时通知我" }).click();
  const saving = page.getByRole("button", { name: "正在预留…" });
  await expect(saving).toHaveAttribute("aria-disabled", "true");
  await saving.click({ force: true });
  answer.open();
  await expect(page.getByText("已预留 1 条，每个新红包用 1 条")).toBeVisible();
  expect(asked).toEqual([1]);

  // None to spare: nothing is set, and the way to add one is shown.
  await page.getByRole("button", { name: "再加 1 条" }).click();
  const dialog = page.getByRole("dialog", { name: "还差 1 条微通知" });
  await expect(dialog).toBeVisible();
  // In a small window beside this one; where none may open, in a new tab.
  const app =
    "https://linux.do/apps/01a19ba5-b9d2-766f-9fb9-b7eddc10e0c7?embed_mode=true&page=notice&for=square&n=2";
  const link = dialog.getByRole("link", { name: "打开小程序" });
  await page.evaluate(() => {
    const open = window.open.bind(window);
    window.open = (url, target, features) => {
      document.documentElement.dataset.opened = features;
      return open(url, target, features);
    };
  });
  const small = await opened(page, () => link.click());
  expect(small).toEqual({ url: app, opener: null });
  await expect(page.locator("html")).toHaveAttribute(
    "data-opened",
    /^popup,width=460,/,
  );
  await page.evaluate(() => {
    window.open = () => null;
  });
  const tab = await opened(page, () => link.click());
  expect(tab).toEqual({ url: app, opener: null });
  // Back without one: it stays.
  const back = () =>
    page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const read = page.waitForResponse("**/api/square/watch");
  await back();
  await read;
  await expect(dialog).toBeVisible();
  // Back with one more free, and it cannot be saved: it stays and says so.
  free = 1;
  down = true;
  await back();
  await expect(dialog.getByText("没有保存，请稍后再试。")).toBeVisible();
  // The link that had the focus is gone; the keyboard is still in there.
  const retry = dialog.getByRole("button", { name: "再试一次" });
  await expect(retry).toBeFocused();
  down = false;
  await retry.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("已预留 2 条，每个新红包用 1 条")).toBeVisible();
  expect(asked).toEqual([1, 2, 2]);

  // A new 红包 used one meanwhile: one more is one more than what is left.
  reserved = 1;
  free = 5;
  answer = gate();
  await page.getByRole("button", { name: "再加 1 条" }).click();
  await expect(saving).toBeVisible();
  // Nothing else goes until it is in.
  const release = page.getByRole("button", { name: "取消预留" });
  await expect(release).toHaveAttribute("aria-disabled", "true");
  await release.click({ force: true });
  answer.open();
  await expect(page.getByRole("button", { name: "再加 1 条" })).toBeVisible();
  await expect(page.getByText("已预留 2 条，每个新红包用 1 条")).toBeVisible();
  expect(asked).toEqual([1, 2, 2, 2]);

  // The next one short opens as new, with no word of the error before, and
  // goes by itself once there is one more, added on a phone beside this page.
  free = 0;
  await page.getByRole("button", { name: "再加 1 条" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("没有保存，请稍后再试。")).toBeHidden();
  free = 1;
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByText("已预留 3 条，每个新红包用 1 条")).toBeVisible();

  // Not saved, it says so until what is set has changed.
  down = true;
  await release.click();
  const unsaved = page.getByText("没有保存，请稍后再试。");
  await expect(unsaved).toBeVisible();
  down = false;
  reserved = 2;
  free = 1;
  await back();
  await expect(page.getByText("已预留 2 条，每个新红包用 1 条")).toBeVisible();
  await expect(unsaved).toBeHidden();
  reserved = 3;
  free = 0;
  await back();
  await expect(page.getByText("已预留 3 条，每个新红包用 1 条")).toBeVisible();

  await release.click();
  // 取消预留 is gone; the keyboard is on the button that sets it again.
  await expect(
    page.getByRole("button", { name: "有新红包时通知我" }),
  ).toBeFocused();
  const said = page.getByText("已取消，3 条恢复可用");
  await expect(said).toBeVisible();
  expect(asked).toEqual([1, 2, 2, 2, 3, 3, 0]);
  // Set again in the 小程序: that word goes.
  reserved = 1;
  await back();
  await expect(page.getByText("已预留 1 条，每个新红包用 1 条")).toBeVisible();
  await expect(said).toBeHidden();
  // As many as can be set aside here: why there is no 再加 1 条.
  reserved = 30;
  await back();
  await expect(
    page.getByText("最多预留 20 条，用掉一些后才能再加。"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "再加 1 条" })).toBeHidden();
  // And stays gone when a new 红包 uses that one.
  reserved = 0;
  await back();
  await expect(
    page.getByRole("button", { name: "有新红包时通知我" }),
  ).toBeVisible();
  await expect(said).toBeHidden();
});

test("私信通知：给红包广场预留微通知和广场页一样，能加、能取消，加到 20 条说明原因", async ({
  page,
}) => {
  await mockSession(page, viewer);
  // As the server counts them.
  let free = 1;
  let reserved = 0;
  let closed = false;
  let down = false;
  const settings = (): NoticeSettingsView => ({
    availability: "ok",
    switches: Object.fromEntries(
      NOTICE_CATEGORIES.map((category) => [category, true]),
    ) as Record<NoticeCategory, boolean>,
    groups: { judge: false, points: false },
    recent: [],
    reminders: [],
    mini: {
      ready: free + reserved,
      free,
      soonest: null,
      reserved: reserved
        ? [{ for: { kind: "square" }, count: reserved, title: null }]
        : [],
    },
  });
  await page.route("**/api/me/notifications", (route) =>
    route.fulfill({ json: settings() }),
  );
  await page.route("**/api/me/notifications/release", (route) => {
    const released = reserved;
    free += reserved;
    reserved = 0;
    return route.fulfill({ json: { ...settings(), released } });
  });
  const asked: number[] = [];
  let answer = gate();
  answer.open();
  await page.route("**/api/square/watch", async (route) => {
    let short = 0;
    if (route.request().method() === "PUT") {
      await answer.passed;
      if (down) return route.fulfill({ status: 503, json: { error: {} } });
      const wanted = (route.request().postDataJSON() as { reserved: number })
        .reserved;
      asked.push(wanted);
      short = Math.max(0, wanted - reserved - free);
      if (!short) {
        free -= wanted - reserved;
        reserved = wanted;
      }
    }
    return route.fulfill({
      json: {
        squareWatch: closed ? null : { watching: reserved > 0, reserved, free },
        waiting: 0,
        ...(short ? { short } : {}),
      } satisfies SquareWatchView,
    });
  });
  await openApp(page, "/notifications");
  const row = page
    .getByRole("listitem")
    .filter({ hasText: "红包广场有新红包" });
  const first = row.getByRole("button", { name: "有新红包时通知我" });
  const more = row.getByRole("button", { name: "再加 1 条" });
  const release = row.getByRole("button", { name: "取消预留" });
  // None set aside yet: the row is there to begin with.
  await expect(first).toBeVisible();
  await expect(release).toHaveCount(0);
  answer = gate();
  await first.click();
  const saving = row.getByRole("button", { name: "正在预留…" });
  await expect(saving).toHaveAttribute("aria-disabled", "true");
  await saving.click({ force: true });
  answer.open();
  await expect(more).toBeVisible();
  await expect(row).toContainText("1 条");
  await expect(release).toBeVisible();
  expect(asked).toEqual([1]);

  // None to spare: the way to add one, and with it there it is set.
  await more.click();
  const dialog = page.getByRole("dialog", { name: "还差 1 条微通知" });
  await expect(dialog).toBeVisible();
  free = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(dialog).toBeHidden();
  await expect(row.getByText("2 条", { exact: true })).toBeVisible();
  expect(asked).toEqual([1, 2, 2]);

  free = 1;
  down = true;
  await more.click();
  await expect(page.getByText("没有保存，请稍后再试。")).toBeVisible();
  down = false;

  // As many as there can be: why there is no 再加 1 条.
  reserved = 19;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(row.getByText("19 条", { exact: true })).toBeVisible();
  await expect(page.getByText("没有保存，请稍后再试。")).toBeHidden();
  await more.click();
  await expect(
    row.getByText("最多预留 20 条，用掉一些后才能再加。"),
  ).toBeVisible();
  await expect(more).toBeHidden();

  // 取消预留 is gone; the keyboard is on the button that sets it again.
  await release.click();
  await expect(page.getByText("已取消，20 条恢复可用")).toBeVisible();
  await expect(first).toBeFocused();
  await expect(release).toBeHidden();

  // Not open: what is set aside can be called off, and that is all.
  closed = true;
  reserved = 2;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(release).toBeVisible();
  await expect(more).toBeHidden();
  reserved = 0;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(row).toHaveCount(0);
});

test("社区小程序的设置：公告没填好会说明；别处刚改过时，没动过的跟着最新的，自己改的还在", async ({
  page,
}) => {
  await page.route("**/api/admin/**", (route) =>
    route.fulfill({ status: 404, json: { error: {} } }),
  );
  await mockSession(page, { ...viewer, isAdmin: true });
  await page.route("**/api/admin/rate-limits", (route) =>
    route.fulfill({
      json: {
        config: {
          version: 1,
          homeIntervalSeconds: 5,
          activityIntervalSeconds: 2,
          updatedAt: Date.now(),
          updatedByUserId: null,
        },
        recentChanges: [],
      },
    }),
  );
  const entry = (id: string, text: string) => ({
    id,
    places: ["home" as const],
    text,
    label: "",
    to: "",
    maxVersion: null,
    on: true,
  });
  let settings: MiniSettings = {
    version: 4,
    noticesOn: true,
    kinds: { opening: true, draw: true, square: true, judge: false },
    sendOn: false,
    board: [entry("a", "第一条")],
    updatedAt: new Date().toISOString(),
  };
  await page.route("**/api/admin/mini", (route) => {
    if (route.request().method() === "PATCH") {
      const { expectedVersion, ...next } = route
        .request()
        .postDataJSON() as UpdateMiniSettingsInput;
      if (expectedVersion !== settings.version)
        return route.fulfill({
          status: 409,
          json: { error: { code: "MINI_SETTINGS_CHANGED", message: "" } },
        });
      settings = {
        ...settings,
        ...next,
        kinds: { ...settings.kinds, ...next.kinds },
        version: settings.version + 1,
      };
    }
    return route.fulfill({ json: { settings } });
  });
  await openApp(page, "/admin/settings?part=mini");
  const all = page.getByRole("switch", { name: "开放微通知" });
  await expect(all).toHaveAttribute("aria-checked", "true");
  const section = page.locator("section", {
    has: page.getByRole("heading", { name: "社区小程序" }),
  });
  await expect(
    section.getByRole("switch", { name: "判定器的通知" }),
  ).toHaveAttribute("aria-checked", "false");
  await section.getByRole("button", { name: "加一条公告" }).click();
  const save = section.getByRole("button", { name: "保存设置" });
  await save.click();
  await expect(section.getByText("第 2 条公告还没填好。")).toBeVisible();
  const second = section.getByLabel("内容").nth(1);
  await expect(second).toBeFocused();
  await second.fill("第二条");
  // Meanwhile, elsewhere: all of it turned off, and another 公告.
  settings = {
    ...settings,
    version: 5,
    noticesOn: false,
    board: [...settings.board, entry("b", "别处加的")],
  };
  await save.click();
  await expect(section.getByText("这里刚在别处改过。")).toBeVisible();
  await expect(all).toHaveAttribute("aria-checked", "false");
  await save.click();
  await expect(section.getByText("已保存，马上生效")).toBeVisible();
  expect(settings.noticesOn).toBe(false);
  expect(settings.board.map(({ text }) => text)).toEqual([
    "第一条",
    "别处加的",
    "第二条",
  ]);

  // Another change is one of its own, 在小程序里发红包 like the rest.
  await section.getByRole("switch", { name: "开放在小程序里发红包" }).click();
  await expect(section.getByText("开放在小程序里发红包 关 → 开")).toBeVisible();
  await save.click();
  await expect(section.getByText("已保存，马上生效")).toBeVisible();
  expect(settings.sendOn).toBe(true);

  // 判定器的通知 starts off, a switch like the other kinds under 开放微通知.
  await all.click();
  const judges = section.getByRole("switch", { name: "判定器的通知" });
  await expect(judges).toHaveAttribute("aria-checked", "false");
  await expect(judges).toHaveAccessibleDescription(/只用微通知，不发邮件/);
  await judges.click();
  await save.click();
  await expect(section.getByText("已保存，马上生效")).toBeVisible();
  expect(settings.kinds).toEqual({
    opening: true,
    draw: true,
    square: true,
    judge: true,
  });
});

test("打开了几十条提醒：先写最近的 5 条，其余展开才看得到，里面的也能关", async ({
  page,
}) => {
  await mockSession(page, viewer);
  const activityId = crypto.randomUUID();
  const at = Date.now() + 3_600_000;
  const all: MyReminder[] = Array.from({ length: 55 }, (_, index) => ({
    key: `r${index + 1}`,
    at: at + index * 1_800_000,
    title: `第 ${index + 1} 回合`,
    activityId,
    hongbao: "得寸进尺",
  }));
  await page.route("**/api/me/notifications", (route) =>
    route.fulfill({
      json: {
        availability: "ok",
        switches: Object.fromEntries(
          NOTICE_CATEGORIES.map((category) => [category, true]),
        ) as Record<NoticeCategory, boolean>,
        groups: { judge: false, points: false },
        recent: [],
        reminders: all,
        mini: {
          ready: 55,
          free: 0,
          soonest: at,
          reserved: [
            {
              for: { kind: "judge", id: activityId },
              count: 55,
              title: "得寸进尺",
            },
          ],
        },
      } satisfies NoticeSettingsView,
    }),
  );
  const sent: unknown[] = [];
  await page.route(
    `**/api/activities/${activityId}/reminders`,
    async (route) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({
        json: { reminders: [] } satisfies RemindersView,
      });
    },
  );
  await openApp(page, "/notifications");
  const list = page.getByRole("region", { name: "打开的提醒" });
  await expect(list.getByRole("switch")).toHaveCount(5);
  await expect(list.getByRole("switch").last()).toHaveAccessibleName(
    "第 5 回合",
  );
  await list.getByRole("button", { name: "展开全部 55 条" }).focus();
  await shot(page, "reminders-many");
  await page.keyboard.press("Enter");
  await expect(list.getByRole("switch")).toHaveCount(55);
  await list.getByRole("switch", { name: "第 55 回合" }).click();
  await expect.poll(() => sent).toEqual([{ keys: ["r55"], on: false }]);
  await list.getByRole("button", { name: "收起" }).click();
  await expect(list.getByRole("switch")).toHaveCount(5);
});

test("打开的提醒：写着哪个红包、什么时候发；关掉后还在，能再打开；没保存就退回来", async ({
  page,
}) => {
  await mockSession(page, viewer);
  const activityId = crypto.randomUUID();
  const at = Date.now() + 40 * 86_400_000;
  const all: MyReminder[] = [
    { key: "energy", at, title: "体力回满", activityId, hongbao: "矿洞夺宝" },
    {
      key: "last",
      at: at + 3_600_000,
      title: "最后一天",
      activityId,
      hongbao: "矿洞夺宝",
    },
  ];
  const on = new Set(["energy", "last"]);
  let fails = false;
  const sent: unknown[] = [];
  await page.route("**/api/me/notifications", (route) =>
    route.fulfill({
      json: {
        availability: "ok",
        switches: Object.fromEntries(
          NOTICE_CATEGORIES.map((category) => [category, true]),
        ) as Record<NoticeCategory, boolean>,
        groups: { judge: false, points: false },
        recent: [],
        reminders: all.filter(({ key }) => on.has(key)),
        mini: {
          ready: 2,
          free: 0,
          soonest: at,
          reserved: [
            {
              for: { kind: "judge", id: activityId },
              count: 2,
              title: "矿洞夺宝",
            },
          ],
        },
      } satisfies NoticeSettingsView,
    }),
  );
  await page.route(
    `**/api/activities/${activityId}/reminders`,
    async (route) => {
      const { keys, ...body } = route.request().postDataJSON() as ReminderInput;
      const [key] = keys;
      sent.push({ key, ...body });
      if (fails || !key)
        return route.fulfill({
          status: 503,
          json: { error: { code: "REMINDER_BUSY", message: "没有打开" } },
        });
      if (body.on) on.add(key);
      else on.delete(key);
      return route.fulfill({
        json: {
          reminders: all.map(({ key, at, title }) => ({
            key,
            at,
            title,
            message: "可以再挖了。",
            on: on.has(key),
          })),
        } satisfies RemindersView,
      });
    },
  );
  await openApp(page, "/notifications");
  const list = page.getByRole("region", { name: "打开的提醒" });
  const energy = list.getByRole("switch", { name: "体力回满" });
  const last = list.getByRole("switch", { name: "最后一天" });
  await expect(energy).toBeChecked();
  await expect(last).toBeChecked();
  await expect(energy).toHaveAccessibleDescription(
    /^(\d+年)?\d+月\d+日 \d\d:\d\d · 矿洞夺宝$/,
  );
  await expect(list.getByRole("link", { name: "矿洞夺宝" })).toHaveCount(2);
  // Those set aside are theirs too: 取消预留 takes them along.
  await expect(
    page.getByText(
      "下面打开的 2 条提醒也用这些微通知，取消预留会一起关掉提醒。",
    ),
  ).toBeVisible();
  await shot(page, "reminders");

  await energy.click();
  await expect(energy).not.toBeChecked();
  await expect.poll(() => sent).toEqual([{ key: "energy", on: false }]);
  await expect(last).toBeChecked();
  await energy.click();
  await expect(energy).toBeChecked();
  await expect
    .poll(() => sent.at(-1))
    .toEqual({ key: "energy", on: true, reserve: true });

  fails = true;
  await last.click();
  await expect(last).toHaveAccessibleDescription("没有保存，请稍后再试。");
  await expect(last).toBeChecked();

  // Off, it is gone once the page is read anew.
  fails = false;
  await energy.click();
  await expect.poll(() => on.has("energy")).toBe(false);
  await reloadApp(page);
  await expect(last).toBeChecked();
  await expect(energy).toHaveCount(0);
});
