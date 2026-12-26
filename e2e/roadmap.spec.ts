import { expect, type Page, test } from "@playwright/test";
import type {
  RoadmapDetail,
  RoadmapItem,
  RoadmapList,
  RoadmapSummary,
} from "../packages/contracts/src";
import { type MockUser, mockSession, openApp, viewer } from "./support/app";

// 施工中 (docs/roadmap-design.md): 正在施工 in gold, 已完成 and 不做的 in
// their own dialogs, 功能请求 with votes, asking for one, one's own changed
// or taken back, and the 站长's moves in 网站管理 (list + detail).

const daysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();
const person = (username: string) => ({
  username,
  displayName: username,
  avatarUrl: null,
});

function item(over: Partial<RoadmapItem> & { id: string; title: string }) {
  return {
    status: "request",
    detail: "",
    author: person("xiaoming"),
    byOwner: false,
    votes: 0,
    voted: false,
    mine: false,
    createdAt: daysAgo(3),
    startedAt: null,
    doneAt: null,
    reason: null,
    note: null,
    ...over,
  } satisfies RoadmapItem;
}

const BUILDING = "11111111-1111-4111-8111-111111111111";
const DONE = "22222222-2222-4222-8222-222222222222";
const HOT = "33333333-3333-4333-8333-333333333333";
const MINE = "44444444-4444-4444-8444-444444444444";
const DECLINED = "55555555-5555-4555-8555-555555555555";

const owner: MockUser = { ...viewer, isAdmin: true };

async function mockRoadmap(page: Page, user: MockUser | null) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const state = {
    building: item({
      id: BUILDING,
      status: "building",
      title: "判定记录",
      detail: "按时间线看每一次提交和判定器的判定。",
      votes: 27,
      startedAt: daysAgo(3),
      note: { text: "在写按人的列表", at: daysAgo(0.1) },
    }),
    hot: item({
      id: HOT,
      title: "深色模式",
      detail: "晚上打开太亮了。",
      votes: 19,
      author: person("xiaogang"),
    }),
    mine: item({
      id: MINE,
      title: "红包记录能按金额排序",
      votes: 1,
      voted: true,
      mine: true,
      createdAt: daysAgo(1),
    }),
    voteFails: false,
  };
  const done = item({
    id: DONE,
    status: "done",
    title: "定时开放",
    detail: "草稿定好时间，到点自己开放。",
    votes: 33,
    doneAt: daysAgo(1),
  });
  const declined = item({
    id: DECLINED,
    status: "declined",
    title: "红包能换封面",
    reason: "先不做图片上传",
    votes: 4,
  });
  await mockSession(page, user);
  await page.route("**/api/roadmap**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (method !== "GET")
      sent.push({
        method,
        path,
        body: request.postData() ? request.postDataJSON() : null,
      });
    if (path === "/api/roadmap")
      return route.fulfill({
        json: {
          building: [state.building],
          counts: { request: 2, done: 1, declined: 1 },
        } satisfies RoadmapSummary,
      });
    if (path === "/api/roadmap/similar")
      return route.fulfill({
        json: {
          items: (url.searchParams.get("q") ?? "").includes("深色")
            ? [state.hot]
            : [],
          nextCursor: null,
        } satisfies RoadmapList,
      });
    if (path === "/api/roadmap/items" && method === "POST")
      return route.fulfill({
        status: 201,
        json: {
          item: item({
            id: "66666666-6666-4666-8666-666666666666",
            title: "导出领取记录",
            votes: 1,
            voted: true,
            mine: true,
          }),
        },
      });
    if (path === "/api/roadmap/items") {
      const status = url.searchParams.get("status");
      const sort = url.searchParams.get("sort");
      const items =
        status === "done"
          ? [done]
          : status === "declined"
            ? [declined]
            : sort === "new"
              ? [state.mine, state.hot]
              : [state.hot, state.mine];
      return route.fulfill({
        json: { items, nextCursor: null } satisfies RoadmapList,
      });
    }
    if (path.endsWith("/vote")) {
      if (state.voteFails)
        return route.fulfill({ status: 500, json: { error: {} } });
      const { voted } = request.postDataJSON() as { voted: boolean };
      state.hot = {
        ...state.hot,
        voted,
        votes: state.hot.votes + (voted ? 1 : -1),
      };
      return route.fulfill({
        json: { votes: state.hot.votes, voted },
      });
    }
    if (path === `/api/roadmap/items/${MINE}` && method === "DELETE")
      return route.fulfill({ json: { ok: true } });
    const id = path.split("/").at(-1);
    const found = [state.building, state.hot, state.mine, done, declined].find(
      (each) => each.id === id,
    );
    if (found)
      return route.fulfill({
        json: {
          item: found,
          notes:
            found.id === BUILDING
              ? [
                  { text: "在写按人的列表", at: daysAgo(0.1) },
                  { text: "表加好了", at: daysAgo(1) },
                ]
              : [],
        } satisfies RoadmapDetail,
      });
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  return { sent, state };
}

test.describe("施工中", () => {
  test("游客：正在施工的金色卡，已完成和不做的在弹窗里看，功能请求按最热、最新；点赞先登录", async ({
    page,
  }) => {
    const { sent } = await mockRoadmap(page, null);
    await openApp(page, "/roadmap");
    await expect(page).toHaveTitle(/施工中/);
    await expect(
      page.getByText(
        "站长正在做的、做完了的，还有大家想要的。想要哪个，就给它点个赞。",
      ),
    ).toBeVisible();
    const building = page.locator("article").filter({ hasText: "判定记录" });
    await expect(building).toContainText("施工中");
    await expect(building).toContainText("“在写按人的列表”");
    await expect(building).toContainText("开工 3 天 · @xiaoming 提的");
    await expect(building).toHaveClass(/loading-sheen-gold/);
    // 已完成: not on the page; its list opens in a dialog, and one opened
    // from there stacks over it.
    const done = page.getByRole("button", { name: "已完成 1 件" });
    await expect(done).toHaveAttribute("aria-haspopup", "dialog");
    await expect(page.getByText("定时开放")).toHaveCount(0);
    await done.click();
    const doneDialog = page.getByRole("dialog", { name: "已完成 · 1 件" });
    await doneDialog.getByRole("button", { name: /定时开放/ }).click();
    const opened = page.getByRole("dialog", { name: "定时开放" });
    await expect(opened).toContainText("草稿定好时间，到点自己开放。");
    await expect(page).toHaveURL(new RegExp(`[?&]item=${DONE}`));
    await opened.getByRole("button", { name: "关闭" }).click();
    await expect(opened).toBeHidden();
    await doneDialog.getByRole("button", { name: "关闭" }).click();
    await expect(doneDialog).toBeHidden();
    // 功能请求: 最热 first, then 最新 in the address.
    const cards = page.locator("article").filter({ hasNotText: "施工中" });
    await expect(cards.first()).toContainText("深色模式");
    await page.getByRole("button", { name: "最新" }).click();
    await expect(page).toHaveURL(/[?&]sort=new/);
    await expect(cards.first()).toContainText("红包记录能按金额排序");
    await page.getByRole("button", { name: "不做的 1 件" }).click();
    const declined = page.getByRole("dialog", { name: "不做的 · 1 件" });
    await expect(declined.getByText("不做：先不做图片上传")).toBeVisible();
    await declined.getByRole("button", { name: "关闭" }).click();
    await expect(declined).toBeHidden();
    // A guest's 赞 asks to sign in, and sends nothing.
    await page.getByRole("button", { name: /^点赞，现在 19 个/ }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(sent).toEqual([]);
  });

  test("点赞：按下就变朱红、数字加一，再点取消；存不上弹回去并写点赞没成功", async ({
    page,
  }) => {
    const { sent, state } = await mockRoadmap(page, viewer);
    await openApp(page, "/roadmap");
    const vote = page.getByRole("button", { name: /^点赞，现在 19 个/ });
    await vote.click();
    const voted = page.getByRole("button", { name: /^点赞，现在 20 个/ });
    await expect(voted).toHaveAttribute("aria-pressed", "true");
    expect(sent.at(-1)).toEqual({
      method: "PUT",
      path: `/api/roadmap/items/${HOT}/vote`,
      body: { voted: true },
    });
    state.voteFails = true;
    await voted.click();
    await expect(page.getByText("点赞没成功，再试一次。")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^点赞，现在 20 个/ }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  test("提一个需求：打字时列出像的，提交后切到最新；自己的打开能改、能删掉", async ({
    page,
  }) => {
    const { sent } = await mockRoadmap(page, viewer);
    await openApp(page, "/roadmap");
    await page.getByRole("button", { name: "提一个需求" }).first().click();
    const dialog = page.getByRole("dialog", { name: "提一个需求" });
    await dialog.getByLabel("想要什么").fill("深色模式");
    await expect(dialog.getByText("可能有人提过了")).toBeVisible();
    await expect(
      dialog.getByText("如果是同一件事，给它点个赞就行，不用再提。"),
    ).toBeVisible();
    await dialog.getByLabel("想要什么").fill("导出领取记录");
    await dialog.getByLabel("说明").fill("想做表格");
    await dialog.getByRole("button", { name: "提交" }).click();
    await expect(dialog).toBeHidden();
    expect(sent.at(-1)).toEqual({
      method: "POST",
      path: "/api/roadmap/items",
      body: { title: "导出领取记录", detail: "想做表格" },
    });
    await expect(page).toHaveURL(/[?&]sort=new/);
    // One's own, opened from the address: 改 and 删掉.
    await openApp(page, `/roadmap?item=${MINE}`);
    const opened = page.getByRole("dialog", { name: "红包记录能按金额排序" });
    await expect(opened).toBeVisible();
    await opened.getByRole("button", { name: "删掉" }).click();
    const confirm = page.getByRole("dialog", { name: "删掉这个需求？" });
    await expect(confirm).toContainText(
      "删掉后，这个需求和它收到的赞都会消失。",
    );
    await confirm.getByRole("button", { name: "删掉" }).click();
    await expect(confirm).toBeHidden();
    expect(sent.at(-1)).toMatchObject({
      method: "DELETE",
      path: `/api/roadmap/items/${MINE}`,
    });
  });

  test("施工中的一件打开：进展一句一行，新的在上", async ({ page }) => {
    await mockRoadmap(page, viewer);
    await openApp(page, "/roadmap");
    await page.getByRole("button", { name: "判定记录" }).click();
    const dialog = page.getByRole("dialog", { name: "判定记录" });
    await expect(page).toHaveURL(new RegExp(`[?&]item=${BUILDING}`));
    const notes = dialog.locator("li");
    await expect(notes).toHaveCount(2);
    await expect(notes.first()).toContainText("在写按人的列表");
  });

  /**
   * 网站管理's API over its own few items: a move changes the one it is
   * for, a list has what its status and `q` match.
   */
  async function mockAdmin(page: Page) {
    const rows = [
      item({
        id: MINE,
        title: "红包记录能按金额排序",
        votes: 1,
        authorId: "asker-1",
        createdAt: daysAgo(1),
      }),
      item({ id: HOT, title: "深色模式", votes: 19, authorId: "asker-2" }),
      item({
        id: BUILDING,
        status: "building",
        title: "判定记录",
        startedAt: daysAgo(3),
        authorId: "asker-1",
      }),
    ];
    let notes = [
      { id: "note-2", text: "在写按人的列表", at: daysAgo(0.1) },
      { id: "note-1", text: "表加好了", at: daysAgo(1) },
    ];
    const acts: { path: string; body: Record<string, string> }[] = [];
    const lists: URLSearchParams[] = [];
    await mockSession(page, owner);
    await page.route("**/api/admin/roadmap**", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const id = url.pathname.split("/").at(-1);
      const found = rows.find((row) => row.id === id);
      if (request.method() === "POST") {
        const body = request.postDataJSON() as Record<string, string>;
        acts.push({ path: url.pathname, body });
        if (!found) {
          const made = item({
            id: "66666666-6666-4666-8666-666666666666",
            title: body.title ?? "",
            status: "building",
            byOwner: true,
          });
          rows.unshift(made);
          return route.fulfill({ status: 201, json: { item: made } });
        }
        if (body.action === "decline") {
          found.status = "declined";
          found.reason = body.reason ?? null;
        }
        if (body.action === "hide") found.hidden = true;
        // Gone from every list, as its votes went over.
        if (body.action === "merge") rows.splice(rows.indexOf(found), 1);
        if (body.action === "start") {
          found.status = "building";
          found.startedAt = new Date().toISOString();
        }
        if (body.action === "note_delete")
          notes = notes.filter((note) => note.id !== body.note);
        if (body.action === "note_edit")
          notes = notes.map((note) =>
            note.id === body.note ? { ...note, text: body.text ?? "" } : note,
          );
        return route.fulfill({ json: { item: found } });
      }
      if (url.pathname.endsWith("/similar"))
        return route.fulfill({
          json: {
            items: (url.searchParams.get("q") ?? "").includes("深色")
              ? rows.filter((row) => row.id === HOT)
              : [],
            nextCursor: null,
          },
        });
      if (url.pathname !== "/api/admin/roadmap")
        return found
          ? route.fulfill({
              json: { item: found, notes: found.id === BUILDING ? notes : [] },
            })
          : route.fulfill({
              status: 404,
              json: {
                error: {
                  code: "ROADMAP_NOT_FOUND",
                  message: "没有找到这个需求。",
                },
              },
            });
      lists.push(url.searchParams);
      const q = url.searchParams.get("q") ?? "";
      const matching = rows.filter((row) => row.title.includes(q));
      const of = (status: string) =>
        matching.filter((row) => row.status === status);
      return route.fulfill({
        json: {
          items: of(url.searchParams.get("status") ?? ""),
          nextCursor: null,
          counts: {
            request: of("request").length,
            building: of("building").length,
            done: of("done").length,
            declined: of("declined").length,
          },
        },
      });
    });
    return { acts, lists };
  }

  test("网站管理 · 施工：不做要写原因，做完那一件还在眼前，写着现在在哪里；新建时提醒像的，建好就打开", async ({
    page,
  }) => {
    const { acts } = await mockAdmin(page);
    await openApp(page, "/admin/roadmap");
    const pane = page.getByRole("complementary", { name: "详情" });
    const row = page.getByRole("button", { name: /深色模式/ });
    await row.click();
    await expect(pane.getByRole("link", { name: "@xiaoming" })).toHaveAttribute(
      "href",
      "/admin/users?id=asker-2",
    );
    await expect(
      pane.getByRole("link", { name: "在施工页看" }),
    ).toHaveAttribute("href", `/roadmap?item=${HOT}`);
    await pane.getByRole("button", { name: "不做", exact: true }).click();
    const decline = page.getByRole("dialog", { name: "不做「深色模式」？" });
    await decline.getByLabel("原因").fill("先把亮色做好");
    await decline.getByRole("button", { name: "不做" }).click();
    await expect(decline).toBeHidden();
    expect(acts.at(-1)).toEqual({
      path: `/api/admin/roadmap/items/${HOT}`,
      body: { action: "decline", reason: "先把亮色做好" },
    });
    // Still where it was, with its new status, its detail open.
    await expect(row).toContainText("不做");
    await expect(pane).toContainText("先把亮色做好");
    await expect(
      pane.getByRole("button", { name: "恢复成功能请求" }),
    ).toBeVisible();
    await pane.getByRole("button", { name: "去“不做”里看" }).click();
    await expect(page).toHaveURL(
      new RegExp(`status=declined&id=${HOT}|id=${HOT}&status=declined`),
    );
    await expect(row).toHaveAttribute("aria-current", "true");

    await page.getByRole("button", { name: "新建" }).click();
    const create = page.getByRole("dialog", { name: "新建" });
    await create.getByLabel("标题").fill("深色模式的开关");
    await expect(create.getByText("可能已经有了")).toBeVisible();
    await create.getByLabel("标题").fill("施工页");
    await expect(create.getByText("可能已经有了")).toBeHidden();
    await create.getByRole("button", { name: "新建" }).click();
    await expect(create).toBeHidden();
    expect(acts.at(-1)).toEqual({
      path: "/api/admin/roadmap/items",
      body: { title: "施工页", detail: "", status: "building" },
    });
    await expect(page).toHaveURL(/status=building/);
    await expect(pane).toContainText("施工页");
  });

  test("网站管理 · 施工：最热和搜索在地址里，每段的件数跟着搜索；链接带着编号来的，自己找到它在哪一段", async ({
    page,
  }) => {
    const { lists } = await mockAdmin(page);
    await openApp(page, `/admin/roadmap?id=${BUILDING}`);
    await expect(page).toHaveURL(/status=building/);
    const pane = page.getByRole("complementary", { name: "详情" });
    await expect(pane).toContainText("判定记录");
    const statuses = page.getByRole("group", { name: "施工分类" });
    // Only 功能请求 has an order to choose.
    const order = page.getByRole("group", { name: "排序" });
    await expect(order).toBeHidden();
    await statuses.getByRole("button", { name: /功能请求/ }).click();
    await order.getByRole("button", { name: "最热" }).click();
    await expect(page).toHaveURL(/sort=hot/);
    await expect.poll(() => lists.at(-1)?.get("sort")).toBe("hot");
    await page.getByRole("searchbox", { name: "搜索需求" }).fill("判定");
    await expect(page).toHaveURL(/q=/);
    await expect(page.getByText("“功能请求”里没有找到")).toBeVisible();
    await expect(
      statuses.getByRole("button", { name: /施工中/ }),
    ).toContainText("1");
    await expect(
      statuses.getByRole("button", { name: /功能请求/ }),
    ).toContainText("0");
  });

  test("网站管理 · 施工：写过的进展能改、能删掉，删之前先问", async ({
    page,
  }) => {
    const { acts } = await mockAdmin(page);
    await openApp(page, `/admin/roadmap?status=building&id=${BUILDING}`);
    const pane = page.getByRole("complementary", { name: "详情" });
    await pane
      .getByRole("button", { name: "改这句进展：在写按人的列表" })
      .click();
    const edit = page.getByRole("dialog", { name: "改这句进展" });
    await expect(edit.getByLabel("进展")).toHaveValue("在写按人的列表");
    await edit.getByLabel("进展").fill("按人的列表写好了");
    await edit.getByRole("button", { name: "保存" }).click();
    await expect(edit).toBeHidden();
    await expect(pane).toContainText("按人的列表写好了");
    await pane.getByRole("button", { name: "删掉这句进展：表加好了" }).click();
    const remove = page.getByRole("dialog", { name: "删掉这句进展？" });
    await expect(remove).toContainText("原来的话留在操作记录里。");
    await remove.getByRole("button", { name: "删掉" }).click();
    await expect(remove).toBeHidden();
    await expect(pane.getByText("表加好了")).toHaveCount(0);
    expect(acts.map(({ body }) => body)).toEqual([
      { action: "note_edit", note: "note-2", text: "按人的列表写好了" },
      { action: "note_delete", note: "note-1" },
    ]);
  });

  test("网站管理 · 施工：接连开工几件，都留在原来的位置；换一段再回来就不在了", async ({
    page,
  }) => {
    await mockAdmin(page);
    await openApp(page, "/admin/roadmap");
    const pane = page.getByRole("complementary", { name: "详情" });
    const rows = page
      .getByRole("listitem")
      .getByRole("button")
      .filter({ hasText: "赞" });
    await expect(rows).toHaveCount(2);
    // The second first, then the one over it.
    await rows.nth(1).click();
    await pane.getByRole("button", { name: "开工" }).click();
    await expect(rows.nth(1)).toContainText("施工中");
    await rows.nth(0).click();
    await pane.getByRole("button", { name: "开工" }).click();
    await expect(rows.nth(0)).toContainText("施工中");
    // Once the list is read again and any row leaving it has gone.
    await page.waitForTimeout(700);
    await expect(rows).toHaveText([/红包记录能按金额排序/, /深色模式/]);
    const statuses = page.getByRole("group", { name: "施工分类" });
    await statuses.getByRole("button", { name: /不做的/ }).click();
    await expect(page.getByText("红包记录能按金额排序")).toHaveCount(0);
    await statuses.getByRole("button", { name: /功能请求/ }).click();
    await expect(rows).toHaveCount(0);
  });

  test("网站管理 · 施工：隐藏过再标为重复的，不留在列表里", async ({
    page,
  }) => {
    await mockAdmin(page);
    await openApp(page, "/admin/roadmap");
    const pane = page.getByRole("complementary", { name: "详情" });
    const row = page
      .getByRole("listitem")
      .getByRole("button", { name: /红包记录能按金额排序/ });
    await row.click();
    await pane.getByRole("button", { name: "隐藏", exact: true }).click();
    await expect(pane).toContainText("隐藏中");
    await pane.getByRole("button", { name: "标为重复…" }).click();
    const pick = page.getByRole("dialog", { name: /和哪个需求重复/ });
    await pick.getByLabel("搜索需求").fill("深色");
    await pick.getByRole("button", { name: "就是这个" }).click();
    await page
      .getByRole("dialog", { name: /标为「深色模式」的重复/ })
      .getByRole("button", { name: "标为重复" })
      .click();
    await expect(page).toHaveURL(new RegExp(`id=${HOT}`));
    await expect(row).toHaveCount(0);
  });

  test("网站管理 · 施工：地址里的那一件没有了，写出来", async ({ page }) => {
    await mockAdmin(page);
    await openApp(
      page,
      "/admin/roadmap?id=77777777-7777-4777-8777-777777777777",
    );
    await expect(
      page
        .getByRole("complementary", { name: "详情" })
        .getByText("没有找到这个需求。"),
    ).toBeVisible();
  });

  test("网站管理 · 施工：进展晚到，不推动按钮", async ({ page }) => {
    await mockAdmin(page);
    let show: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      show = resolve;
    });
    await page.route(
      `**/api/admin/roadmap/items/${BUILDING}`,
      async (route) => {
        await held;
        return route.fallback();
      },
    );
    await openApp(page, "/admin/roadmap?status=building");
    await page.getByRole("button", { name: /判定记录/ }).click();
    const pane = page.getByRole("complementary", { name: "详情" });
    const press = pane.getByRole("button", { name: "写一句进展" });
    await expect(press).toBeVisible();
    await page.waitForTimeout(400);
    const at = (await press.boundingBox())?.y;
    show();
    await expect(pane).toContainText("在写按人的列表");
    expect((await press.boundingBox())?.y).toBe(at);
  });

  test("首页的常用命令有施工中", async ({ page }) => {
    await mockSession(page, null);
    await openApp(page, "/");
    await expect(page.getByRole("link", { name: /施工中/ })).toBeVisible();
  });
});
