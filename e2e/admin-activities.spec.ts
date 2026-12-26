import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AdminActivityListItem } from "../packages/contracts/src";
import {
  activity,
  activityDetail,
  activityId,
  admin,
  answer,
  draftId,
  hour,
  list,
  mockAdminBasics,
  payment,
  recipientId,
  user,
} from "./support/admin";
import { csrfToken, mockSession, openApp } from "./support/app";

// 网站管理 · 红包 against a mocked admin API (support/admin.ts).

test.describe("网站管理", () => {
  test.beforeEach(({ page }) => mockAdminBasics(page));

  const pane = (page: Page) =>
    page.getByRole("complementary", { name: "详情" });
  const summary = (
    base: AdminActivityListItem,
    extra: Partial<AdminActivityListItem["summary"]>,
  ) => ({ ...base.summary, ...extra });

  /** Both presses of a double click, before the page has drawn anything. */
  const pressTwice = (button: Locator) =>
    button.evaluate((element: HTMLElement) => {
      element.click();
      element.click();
    });

  test("红包：每行写明总额、作者、玩法、领了多少和状态，定时的写什么时候开放", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const opens = new Date(Date.now() + 26 * hour);
    const plain = activity(activityId, "周末红包");
    const rows = [
      plain,
      activity("draw", "开奖红包", {
        registeredCount: 7,
        drawState: "waiting",
        summary: summary(plain, {
          id: "draw",
          title: "开奖红包",
          funding: "balance",
          reward: { mode: "timed_draw", totalAmount: "20.00", count: 2 },
          draw: {
            state: "waiting",
            registeredCount: 7,
            winnerCount: 2,
            participantLimit: 10,
            deadlineAt: new Date(Date.now() + hour).toISOString(),
          } as AdminActivityListItem["summary"]["draw"],
        }),
      }),
      activity(draftId, "定时红包", {
        lifecycle: "draft",
        claimedCount: 0,
        summary: summary(
          activity(draftId, "定时红包", { lifecycle: "draft" }),
          {
            scheduledOpenAt: opens.toISOString(),
          },
        ),
      }),
    ];
    await answer(page, "activities", () => ({
      ...list(rows, 1000),
      totalOver: true,
    }));
    await openApp(page, "/admin/activities");
    const row = (title: string) =>
      page.getByRole("button", { name: new RegExp(title) });
    await expect(row("周末红包")).toContainText("0.30 LDC");
    await expect(row("周末红包")).toContainText("林间 · 固定均分");
    await expect(row("周末红包")).toContainText("1 / 3 份");
    await expect(row("周末红包")).toContainText("进行中");
    // What it pays from in words: the small 🐟 is for money received.
    await expect(row("开奖红包")).toContainText("20.00 LDC");
    await expect(row("开奖红包")).toContainText(
      /林间 · 限时开奖 · [^·]*\d\d:\d\d · 🐟额/,
    );
    await expect(row("开奖红包")).not.toContainText("在🐟额");
    await expect(row("开奖红包")).toContainText("报名 7 / 10 人");
    await expect(row("定时红包")).toContainText(/待开放 · .*\d\d:\d\d/);
    // Counted to a thousand only.
    await expect(page.getByText("1,000 个以上", { exact: true })).toBeVisible();
  });

  test("红包：筛选写进地址并发给服务器，每一项都能单独去掉", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const queries = await answer(page, "activities", () =>
      list([activity(activityId, "周末红包")]),
    );
    await openApp(page, "/admin/activities");
    await expect(page.getByText("1 个", { exact: true })).toBeVisible();
    await page.getByRole("searchbox", { name: "搜索红包" }).fill("周末");
    await expect
      .poll(() => queries.map((query) => query.get("q")))
      .toContain("周末");
    await expect(page).toHaveURL(/q=/);

    await page.getByRole("button", { name: "筛选", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "筛选红包" });
    const pick = (group: string, name: string) =>
      dialog
        .getByRole("region", { name: group })
        .getByRole("button", { name, exact: true })
        .click();
    await pick("状态", "进行中");
    await pick("玩法", "限时开奖");
    await pick("从哪发", "🐟额");
    await pick("要留意的", "有发放异常");
    await dialog.getByLabel("开始日期").fill("2026-01-05");
    await dialog.getByLabel("结束日期").fill("2026-01-31");
    await expect
      .poll(() => Object.fromEntries(queries.at(-1) ?? []))
      .toEqual({
        q: "周末",
        status: "active",
        play: "timed_draw",
        funding: "balance",
        anomaly: "failed",
        from: "2026-01-05",
        to: "2026-01-31",
      });
    await dialog.getByRole("button", { name: "完成" }).click();
    await expect(page.getByRole("button", { name: /筛选 · 5/ })).toBeVisible();
    for (const word of ["进行中", "限时开奖", "从🐟额发", "有发放异常"])
      await expect(page.getByText(word, { exact: true }).first()).toBeVisible();
    // Kept by a reload, and each goes on its own.
    await page.reload();
    await expect(page.getByText("从🐟额发", { exact: true })).toBeVisible();
    await page
      .getByText("从🐟额发", { exact: true })
      .locator("xpath=following-sibling::button")
      .click();
    await expect(page).not.toHaveURL(/funding=/);
    await expect(page).toHaveURL(/play=timed_draw/);
  });

  test("红包：按金额排只比近 30 天的，三方积分没有一起比", async ({ page }) => {
    await mockSession(page, admin);
    const queries = await answer(page, "activities", () =>
      list([activity(activityId, "周末红包")]),
    );
    // Another page's word for the state is taken too.
    await openApp(page, "/admin/activities?state=ended&anomaly=nonsense");
    await expect.poll(() => queries.at(-1)?.get("status")).toBe("ended");
    expect(queries.at(-1)?.has("anomaly")).toBe(false);
    await page.getByRole("button", { name: "筛选 · 1" }).click();
    const dialog = page.getByRole("dialog", { name: "筛选红包" });
    await dialog.getByRole("button", { name: "金额最大" }).click();
    await expect.poll(() => queries.at(-1)?.get("sort")).toBe("amount");
    expect(queries.at(-1)?.get("from")).toMatch(/^\d{4}-\d\d-\d\d$/);
    await expect(
      dialog.getByRole("button", { name: "近 30 天" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      dialog.getByText("三方积分的单位不一样，按金额排时没有算进来。"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "完成" }).click();
    await expect(page.getByText("金额最大，近 30 天")).toBeVisible();
    await expect(page).not.toHaveURL(/from=/);
    // Only the last day chosen: the 30 days up to it, both ends said.
    await openApp(page, "/admin/activities?sort=amount&to=2026-01-31");
    await expect.poll(() => queries.at(-1)?.get("to")).toBe("2026-01-31");
    expect(queries.at(-1)?.get("from")).toBe("2026-01-02");
    await expect(page.getByText("金额最大", { exact: true })).toBeVisible();
    await expect(
      page.getByText(/^(\d+年)?1月2日到(\d+年)?1月31日创建$/),
    ).toBeVisible();
  });

  test("红包：开奖卡住的写它该开奖的时间，提前满员的不写原定时间", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const plain = activity(activityId, "满员的红包");
    const draw = (
      extra: Partial<AdminActivityListItem["summary"]["draw"] & object>,
    ) =>
      ({
        state: "settling",
        registeredCount: 10,
        winnerCount: null,
        participantLimit: 10,
        deadlineAt: plain.summary.deadlineAt,
        closedAt: null,
        reason: null,
        ...extra,
      }) as AdminActivityListItem["summary"]["draw"];
    const closed = Date.now() - 3 * hour;
    const full = {
      ...plain,
      registeredCount: 10,
      drawState: "settling" as const,
      endedAt: closed,
      lifecycle: "ended" as const,
      summary: summary(plain, {
        status: "ended",
        reward: { mode: "timed_draw", totalAmount: "2.00", count: 2 },
        draw: draw({ closedAt: new Date(closed).toISOString() }),
      }),
    };
    const stoppedId = "aaaaaaaa-1111-4222-8333-777777777777";
    const stopped = {
      ...full,
      id: stoppedId,
      title: "没开成的红包",
      drawState: "empty" as const,
      summary: {
        ...full.summary,
        id: stoppedId,
        title: "没开成的红包",
        fundsStopped: true as const,
        draw: draw({
          state: "empty",
          closedAt: new Date(closed).toISOString(),
        }),
      },
    };
    await answer(page, "activities", () => list([full, stopped]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: {
        ...activityDetail(full),
        endReason: "exhausted",
        drawClosedAt: closed,
      },
    }));
    await answer(page, `activities/${stoppedId}`, () => ({
      activity: {
        ...activityDetail(stopped),
        endReason: "funds",
        drawClosedAt: closed,
        drawPublishedAt: closed,
      },
    }));
    await openApp(page, "/admin/activities?anomaly=draw");
    // As the page itself writes that moment, whatever the clock's zone.
    const clock = await page.evaluate((at) => {
      const date = new Date(at);
      const pad = (value: number) => String(value).padStart(2, "0");
      return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }, closed);
    const row = page.getByRole("button", { name: /满员的红包/ });
    await expect(row).toContainText(new RegExp(`该在 (昨天 )?${clock} 开奖`));
    await row.click();
    await expect(
      pane(page).getByText(new RegExp(`该在 (昨天 )?${clock} 开奖（`)),
    ).toBeVisible();
    // Stopped before its draw, with people signed up: not "nobody did".
    await page.getByRole("button", { name: /没开成的红包/ }).click();
    await expect(pane(page).getByText("没有开奖")).toBeVisible();
    await expect(pane(page).getByText("没有人报名")).toHaveCount(0);
  });

  test("红包：地址里的那一个已经没有了，写出来，宽窄窗口都看得到", async ({
    page,
  }) => {
    await mockSession(page, admin);
    await answer(page, "activities", () =>
      list([activity(activityId, "周末红包")]),
    );
    await answer(
      page,
      `activities/${draftId}`,
      () => ({
        error: { code: "ADMIN_ACTIVITY_NOT_FOUND", message: "未找到红包。" },
      }),
      404,
    );
    await openApp(page, `/admin/activities?id=${draftId}`);
    await expect(pane(page).getByText("未找到红包。")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(pane(page)).toHaveCount(0);
    // In the detail's own place, not over the list, which it pushed down.
    const dialog = page.getByRole("dialog", { name: "红包详情" });
    await expect(dialog.getByText("未找到红包。")).toBeVisible();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/activities$/);
    // Another chosen, it is gone.
    await page.getByRole("button", { name: /周末红包/ }).click();
    await expect(page.getByText("未找到红包。")).toHaveCount(0);
  });

  test("红包详情：为什么结束、付款到了哪一步，点哪一项就去筛好的付款", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const base = activity(activityId, "周末红包", {
      lifecycle: "ended",
      claimedCount: 3,
      endedAt: Date.now() - hour,
    });
    const item = {
      ...base,
      summary: summary(base, {
        status: "ended",
        claimedCount: 3,
        topicUrl: "https://linux.do/t/topic/123/4",
        raise: { amount: "5.00", people: 2, count: 3 },
      }),
      topicId: "123",
      postNumber: 4,
    };
    await answer(page, "activities", () => list([]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: {
        ...activityDetail(item),
        endReason: "exhausted",
        page: {
          url: "https://game.example.com/",
          stoppedAt: null,
          stoppedBy: null,
        },
        payments: {
          total: 6,
          confirmed: 3,
          pending: 2,
          attention: 1,
          failed: 1,
          unknown: 0,
        },
      },
    }));
    await answer(page, "payments", () => list([payment()]));
    // A link from another page: not among the rows, and open all the same.
    await openApp(page, `/admin/activities?id=${activityId}`);
    const detail = pane(page);
    await expect(detail.getByText("领完了")).toBeVisible();
    await expect(detail.getByText("5.00 LDC（2 人，3 笔）")).toBeVisible();
    await expect(detail.getByText("口令 2 个，已关闭首页领取")).toBeVisible();
    await expect(
      detail.getByRole("link", { name: /linux\.do\/t\/topic\/123\/4/ }),
    ).toHaveAttribute("href", "https://linux.do/t/topic/123/4");
    await expect(
      detail.getByRole("button", { name: "停用附带网页" }),
    ).toBeVisible();
    await expect(
      detail.getByRole("link", { name: "林间 @linjian" }),
    ).toHaveAttribute("href", /\/admin\/users\?id=author-1$/);
    const paid = detail.getByRole("region", { name: "发放" });
    await expect(paid.getByRole("listitem")).toHaveText([
      "已发放3 笔",
      "没发完2 笔",
      "其中发放异常1 笔",
      "发放失败1 笔",
    ]);
    await paid.getByRole("link", { name: /发放异常/ }).click();
    await expect(page).toHaveURL(/\/admin\/payments\?/);
    await expect(page).toHaveURL(new RegExp(`activity=${activityId}`));
    await expect(page).toHaveURL(/state=attention/);
    // The way back finds it open.
    await page.goBack();
    await expect(detail.getByText("领完了")).toBeVisible();
  });

  test("红包详情：三方积分的去发放记录，开奖卡住和定时失败写在最上面", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const plain = activity(activityId, "积分红包");
    const points = {
      ...plain,
      summary: summary(plain, {
        funding: "points",
        points: {
          id: "points-1",
          name: "示例积分",
          unit: "星星",
          step: 1,
          host: "points.example.com",
        } as AdminActivityListItem["summary"]["points"],
      }),
    };
    const draftBase = activity(draftId, "没开成的红包", {
      lifecycle: "draft",
      claimedCount: 0,
    });
    const draft = {
      ...draftBase,
      summary: summary(draftBase, {
        scheduleFailure: {
          at: new Date().toISOString(),
          reason: "商户余额不足",
        },
      }),
    };
    const stuckId = "aaaaaaaa-1111-4222-8333-666666666666";
    const stuck = activity(stuckId, "卡住的开奖", {
      drawState: "settling",
      summary: summary(plain, {
        id: stuckId,
        title: "卡住的开奖",
        status: "ended",
        reward: { mode: "timed_draw", totalAmount: "2.00", count: 2 },
        draw: {
          state: "settling",
          registeredCount: 7,
          winnerCount: 2,
          participantLimit: null,
          deadlineAt: new Date(Date.now() - hour).toISOString(),
          closedAt: new Date(Date.now() - hour).toISOString(),
        } as AdminActivityListItem["summary"]["draw"],
      }),
    });
    await answer(page, "activities", () => list([points, draft, stuck]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: activityDetail(points),
    }));
    await answer(page, `activities/${draftId}`, () => ({
      activity: {
        ...activityDetail(draft),
        payments: {
          total: 0,
          confirmed: 0,
          pending: 0,
          attention: 0,
          failed: 0,
          unknown: 0,
        },
      },
    }));
    await answer(page, `activities/${stuckId}`, () => ({
      activity: { ...activityDetail(stuck), drawClosedAt: Date.now() - hour },
    }));
    await openApp(page, "/admin/activities");
    const row = (title: string) =>
      page.getByRole("button", { name: new RegExp(title) });
    const detail = pane(page);
    await row("积分红包").click();
    await expect(detail.getByText("三方积分「示例积分」")).toBeVisible();
    await expect(detail.getByRole("link", { name: /已发放/ })).toHaveAttribute(
      "href",
      new RegExp(`/admin/points/points-1/records\\?.*hongbao=${activityId}`),
    );
    await expect(row("没开成的红包")).toContainText(
      "定时开放没有成功：商户余额不足",
    );
    await row("没开成的红包").click();
    await expect(detail.getByText("定时开放没有成功")).toBeVisible();
    await expect(detail.getByRole("region", { name: "发放" })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "名单" })).toHaveCount(0);
    await row("卡住的开奖").click();
    await expect(detail.getByText("开奖卡住了")).toBeVisible();
  });

  test("红包详情：停用附带网页先问一遍，没成功的留在原处再试一次", async ({
    page,
  }) => {
    await mockSession(page, admin);
    const item = activity(activityId, "周末红包");
    let stopped: number | null = null;
    await answer(page, "activities", () => list([item]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: {
        ...activityDetail(item),
        page: {
          url: "https://game.example.com/",
          stoppedAt: stopped,
          stoppedBy: stopped && "站长",
        },
      },
    }));
    const tokens: (string | undefined)[] = [];
    await page.route(
      `**/api/admin/activities/${activityId}/stop-page`,
      (route) => {
        tokens.push(route.request().headers()["x-csrf-token"]);
        if (tokens.length === 1)
          return route.fulfill({
            status: 503,
            json: {
              error: { code: "BUSY", message: "服务器正忙，请稍后再试。" },
            },
          });
        stopped = Date.now();
        return route.fulfill({ json: { stopped: true } });
      },
    );
    await openApp(page, `/admin/activities?id=${activityId}`);
    await pane(page).getByRole("button", { name: "停用附带网页" }).click();
    const dialog = page.getByRole("dialog", {
      name: "停用「周末红包」的附带网页？",
    });
    expect(tokens).toEqual([]);
    // A double click is one request.
    await pressTwice(dialog.getByRole("button", { name: "停用" }));
    await expect(
      dialog.getByText("停用没有完成。可以再试一次。"),
    ).toBeVisible();
    expect(tokens).toEqual([csrfToken]);
    await dialog.getByRole("button", { name: "再试一次" }).click();
    await expect(dialog).toHaveCount(0);
    expect(tokens).toEqual([csrfToken, csrfToken]);
    await expect(pane(page).getByText(/由 站长 停用/)).toBeVisible();
    await expect(
      pane(page).getByRole("button", { name: "停用附带网页" }),
    ).toHaveCount(0);
  });

  test("红包详情：手机上开名单时详情先收起，关掉名单又回来", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockSession(page, admin);
    const item = activity(activityId, "周末红包");
    await answer(page, "activities", () => list([item]));
    await answer(page, `activities/${activityId}`, () => ({
      activity: activityDetail(item),
    }));
    await openApp(page, "/admin/activities");
    await page.getByRole("button", { name: /周末红包/ }).click();
    const detail = page.getByRole("dialog", { name: "红包详情" });
    await detail.getByRole("button", { name: "名单" }).click();
    const roster = page.getByRole("dialog", { name: /领取名单/ });
    await expect(roster).toBeVisible();
    await expect(detail).toHaveCount(0);
    // Focus is in it, so Esc closes it.
    await expect(roster).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(roster).toHaveCount(0);
    await expect(detail).toBeVisible();
    // Nothing wider than the phone.
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });

  test("下一批没读到：列表末尾可重试，不当作刷新失败", async ({ page }) => {
    await mockSession(page, admin);
    await page.route(
      (url) => url.pathname === "/api/admin/users",
      (route) =>
        new URL(route.request().url()).searchParams.has("cursor")
          ? route.fulfill({ status: 500, json: { error: {} } })
          : route.fulfill({
              json: {
                ...list(
                  [user("admin-1", "站长"), user(recipientId, "小满")],
                  3,
                ),
                nextCursor: `${Date.now()}:${recipientId}`,
              },
            }),
    );
    await openApp(page, "/admin/users");
    await expect(
      page.getByText("后续记录读取失败，可重试加载。"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "重试加载" })).toBeVisible();
    await expect(page.getByText("刷新失败，当前内容已保留。")).toHaveCount(0);
  });
});
