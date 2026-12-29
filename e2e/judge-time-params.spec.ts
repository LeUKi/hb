import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  emptyActivityInput,
  encodeActivityEmoji,
  JUDGE_PROTOCOL,
  type JudgeDeclarations,
  type JudgePage,
  type JudgeParam,
  type JudgeParamsFillInput,
  type ManagedActivity,
  type PublicActivity,
  type PublicJudge,
} from "../packages/contracts/src";
import {
  type MockUser,
  mockSession,
  openApp,
  toParams,
  viewer,
} from "./support/app";

// 时间 params and a table's cards (docs/judge-wake-design.md §7) on the web,
// against a mocked API: 发红包's 参数, what check() is asked with and when, a
// timed draft, 再发一个, and where a 判定器's params and a 红包's are listed.

const JUDGE = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const SENT = "88888888-9999-4aaa-8bbb-cccccccccccc";
const code = "export function judge() { return { ok: false }; }";
const fingerprint = createHash("sha256").update(code).digest("hex");
const deployedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
const member: MockUser = { ...viewer, balance: true, balancePlus: true };

const DAY = 86_400_000;
/** datetime-local's value, in this device's zone. */
const local = (at: number) =>
  new Date(at - new Date(at).getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
/** Tomorrow at this hour. */
function tomorrow(hour: number) {
  const at = new Date();
  at.setDate(at.getDate() + 1);
  at.setHours(hour, 0, 0, 0);
  return at.getTime();
}

const params: JudgeParam[] = [
  {
    key: "drawAt",
    label: "开奖时间",
    type: "time",
    required: false,
    hint: "不填就到截止时开奖。",
  },
  {
    key: "rounds",
    label: "回合",
    type: "table",
    hint: "到时间就不再收这一回合的答案。",
    minRows: 1,
    maxRows: 5,
    revealAtEnd: true,
    columns: [
      { key: "question", label: "题目", type: "text", maxLength: 80 },
      { key: "answer", label: "答案", type: "text", maxLength: 20 },
      {
        key: "other",
        label: "也算对的写法",
        type: "text",
        maxLength: 20,
        required: false,
      },
      { key: "closesAt", label: "收答案到", type: "time" },
      { key: "prize", label: "每人多少", type: "money" },
    ],
    default: [
      { question: null, answer: null, other: null, closesAt: null, prize: 100 },
    ],
  },
];

const declared = (list: JudgeParam[]): JudgeDeclarations => ({
  meta: null,
  params: list,
  hongbao: { total: { default: 500 } },
  check: true,
});

const judge = (list: JudgeParam[] = params): JudgePage => ({
  id: JUDGE,
  name: "定时答题",
  description: "一回合一题，到点公布答案",
  author: { username: "maker", displayName: "做题家", avatarUrl: null },
  basedOn: null,
  featured: true,
  bySiteOwner: false,
  network: false,
  stats: { hongbao: 3, judged: 1200, claimed: 15 },
  own: false,
  listed: true,
  codePublic: "always",
  version: {
    n: 2,
    fingerprint,
    deployedAt,
    declarations: declared(list),
    network: null,
    code,
  },
  versions: [{ n: 2, deployedAt, opened: 3 }],
});

/** The 判定器, its check() saying `problems()`, and what was asked, in order. */
async function mockJudge(page: Page, list?: JudgeParam[]) {
  const asked = {
    order: [] as ("fill" | "check" | "save")[],
    fills: [] as JudgeParamsFillInput[],
    checks: [] as JudgeParamsFillInput[],
    saved: [] as { activity: { judge?: Record<string, unknown> } }[],
    problems: (_: JudgeParamsFillInput) =>
      [] as { key: string; message: string }[],
  };
  await mockSession(page, member);
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        available: true,
        availableMinor: 1_000_000,
        code: { deploysLeft: 7, deployLimit: 10 },
      },
    }),
  );
  await page.route("**/api/judges**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === `/api/judges/${JUDGE}`)
      return route.fulfill({ json: { judge: judge(list) } });
    if (pathname.endsWith("/activities"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  await page.route("**/api/me/judges**", (route) => {
    const { pathname } = new URL(route.request().url());
    const [, kind] = /\/versions\/2\/(fill|check)$/.exec(pathname) ?? [];
    if (kind !== "fill" && kind !== "check")
      return pathname === "/api/me/judges"
        ? route.fulfill({ json: { items: [] } })
        : route.fulfill({ status: 404, json: { error: {} } });
    const body = route.request().postDataJSON() as JudgeParamsFillInput;
    asked.order.push(kind);
    asked[kind === "fill" ? "fills" : "checks"].push(body);
    const problems = asked.problems(body);
    return route.fulfill({
      json: kind === "fill" ? { problems, explanation: null } : { problems },
    });
  });
  // What was sent is all a test looks at: refused, so the form stays.
  await page.route("**/api/activities", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    asked.order.push("save");
    asked.saved.push(route.request().postDataJSON());
    return route.fulfill({
      status: 400,
      json: { error: { code: "INVALID_REQUEST", message: "这次先不存。" } },
    });
  });
  return asked;
}

async function toFill(page: Page) {
  await openApp(page, `/new?judge=${JUDGE}`);
  await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
  await toParams(page);
}

const next = (page: Page) =>
  page.getByRole("button", { name: "下一步" }).first();
const card = (page: Page, n: number) =>
  page.getByRole("group", { name: `回合 ${n}`, exact: true });

/** One round filled in, its time `at`. */
async function fillRound(page: Page, n: number, at: number) {
  const row = card(page, n);
  await row.getByLabel(`第 ${n} 行的题目`).fill("中国的首都是哪里？");
  await row.getByLabel(`第 ${n} 行的答案`).fill("北京");
  await row.getByLabel(`第 ${n} 行的收答案到`).fill(local(at));
}

for (const [name, viewport] of [
  ["桌面", { width: 1280, height: 900 }],
  ["手机", { width: 390, height: 844 }],
] as const)
  test.describe(name, () => {
    test.use({ viewport });

    test("时间和一行一张卡：标题是参数名加序号，一项一行，短文字两个并排；不够填的写在第一张卡上面，能加能删；时间按这台设备的时区存成毫秒", async ({
      page,
    }) => {
      const asked = await mockJudge(page);
      await toFill(page);
      await expect(page.getByText("时间按这台设备的时区。")).toHaveCount(2);
      await expect(page.locator("#hb-param-drawAt")).toHaveAttribute(
        "type",
        "datetime-local",
      );
      // The default's row is there, its empty cells to fill.
      const first = card(page, 1);
      await expect(first).toBeVisible();
      await expect(first.getByLabel("第 1 行的每人多少")).toHaveValue("1.00");
      await expect(first.getByLabel("第 1 行的收答案到")).toHaveValue("");
      await next(page).click();
      const missing = page.getByText("请填写第 1 行的题目", { exact: true });
      await expect(missing).toBeVisible();
      await expect(first.getByLabel("第 1 行的题目")).toHaveAttribute(
        "aria-invalid",
        "true",
      );
      await expect(
        first.getByLabel("第 1 行的也算对的写法"),
      ).not.toHaveAttribute("aria-invalid", "true");
      expect(asked.order).toEqual([]);

      const box = async (label: string) => {
        const found = await first.getByLabel(label).boundingBox();
        if (!found) throw new Error(`${label} is not drawn`);
        return found;
      };
      const [question, answer, other, closesAt, around, said] =
        await Promise.all([
          box("第 1 行的题目"),
          box("第 1 行的答案"),
          box("第 1 行的也算对的写法"),
          box("第 1 行的收答案到"),
          first.boundingBox(),
          missing.boundingBox(),
        ]);
      // Above the first card; one a line but for the two short texts.
      expect(said?.y).toBeLessThan(around?.y ?? 0);
      expect(answer.y).toBeGreaterThan(question.y + question.height);
      expect(other.y).toBe(answer.y);
      expect(other.x).toBeGreaterThan(answer.x + answer.width);
      expect(closesAt.y).toBeGreaterThan(answer.y + answer.height);
      // Nothing wider than its card, nor the page than the screen.
      for (const each of [question, answer, other, closesAt])
        expect(each.x + each.width).toBeLessThan(
          (around?.x ?? 0) + (around?.width ?? 0),
        );
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBe(0);

      const at = tomorrow(20);
      await page.locator("#hb-param-drawAt").fill(local(at + 3_600_000));
      await fillRound(page, 1, at);
      await page.getByRole("button", { name: "加一行" }).click();
      await expect(card(page, 2)).toBeVisible();
      await fillRound(page, 2, at + 1_800_000);
      await card(page, 2).getByLabel("第 2 行的每人多少").fill("2");
      // The first taken away: the second is now the first, its time with it.
      await page.getByRole("button", { name: "删掉回合 1" }).click();
      await expect(card(page, 2)).toHaveCount(0);
      await expect(first.getByLabel("第 1 行的收答案到")).toHaveValue(
        local(at + 1_800_000),
      );
      await expect(first.getByLabel("第 1 行的每人多少")).toHaveValue("2.00");
      await next(page).click();
      await expect(page.locator("#hb-title")).toBeVisible();
      await page.getByRole("button", { name: "存草稿" }).first().click();
      await expect.poll(() => asked.saved.length).toBe(1);
      expect(asked.saved[0]?.activity.judge).toMatchObject({
        params: {
          drawAt: at + 3_600_000,
          rounds: [
            {
              question: "中国的首都是哪里？",
              answer: "北京",
              closesAt: at + 1_800_000,
              prize: 200,
            },
          ],
        },
      });
    });
  });

/** 少数决's rounds: a story of several lines in each, two sides, a prize. */
const story: JudgeParam[] = [
  {
    key: "rounds",
    label: "回合",
    type: "table",
    hint: "上一回合揭晓，下一回合就开始；到那回合才公开",
    minRows: 2,
    maxRows: 10,
    revealAtEnd: true,
    columns: [
      { key: "at", label: "揭晓时间", type: "time" },
      { key: "question", label: "题目", type: "text", maxLength: 40 },
      {
        key: "background",
        label: "背景故事",
        type: "textarea",
        maxLength: 60,
        required: false,
      },
      { key: "a", label: "选项 A", type: "text", maxLength: 14 },
      { key: "b", label: "选项 B", type: "text", maxLength: 14 },
      { key: "prize", label: "小奖", type: "money", required: false },
      { key: "seats", label: "名额", type: "integer", required: false },
      { key: "hint", label: "提示", type: "text", required: false },
    ],
    default: Array.from({ length: 4 }, () => ({
      at: null,
      question: null,
      background: null,
      a: null,
      b: null,
      prize: null,
      seats: null,
      hint: null,
    })),
  },
];

/** A row of `story`'s question and two sides. */
async function fillSides(page: Page, n: number) {
  const row = card(page, n);
  await row.getByLabel(`第 ${n} 行的题目`).fill("往哪边走？");
  await row.getByLabel(`第 ${n} 行的选项 A`).fill("北");
  await row.getByLabel(`第 ${n} 行的选项 B`).fill("南");
}

/** The 揭晓时间 of a row of `story`. */
const timeBox = (page: Page, n: number) =>
  page.getByLabel(`第 ${n} 行的揭晓时间`);
const early = (page: Page, n: number, words = "比上一行早") =>
  card(page, n).getByText(words, { exact: true });

for (const [name, viewport] of [
  ["桌面", { width: 1280, height: 900 }],
  ["手机", { width: 390, height: 844 }],
] as const)
  test.describe(name, () => {
    test.use({ viewport });

    test("多行文字占一整行，跟着字长高，写着几个字，超了标红；换行照样留着；八列的卡片，短的两个一行，都不出格", async ({
      page,
    }) => {
      const asked = await mockJudge(page, story);
      await toFill(page);
      const first = card(page, 1);
      const field = first.getByLabel("第 1 行的背景故事");
      await expect(first.getByText("0 / 60")).toBeVisible();
      const box = async (label: string) => {
        const found = await first.getByLabel(`第 1 行的${label}`).boundingBox();
        if (!found) throw new Error(`${label} is not drawn`);
        return found;
      };
      const before = await box("背景故事");
      const text =
        "岛上只剩两条船。\n\n一条往北，一条往南，\n没人知道哪条会沉。";
      await field.fill(text);
      await expect(first.getByText(`${text.length} / 60`)).toBeVisible();
      const [question, grown, a, b, prize, seats, hint, around] =
        await Promise.all([
          box("题目"),
          box("背景故事"),
          box("选项 A"),
          box("选项 B"),
          box("小奖"),
          box("名额"),
          box("提示"),
          first.boundingBox(),
        ]);
      // Four lines of it now, all of them in sight.
      expect(grown.height).toBeGreaterThanOrEqual(before.height + 48);
      expect(
        await field.evaluate(
          (element) => element.scrollHeight - element.clientHeight,
        ),
      ).toBeLessThanOrEqual(1);
      // A line of its own, as wide as a long text's; short ones share one.
      expect(grown.y).toBeGreaterThan(question.y + question.height);
      expect(a.y).toBeGreaterThan(grown.y + grown.height);
      expect(b.y).toBe(a.y);
      expect(seats.y).toBe(prize.y);
      expect(hint.y).toBeGreaterThan(seats.y + seats.height);
      expect(Math.abs(grown.width - hint.width)).toBeLessThan(2);
      const edge = (around?.x ?? 0) + (around?.width ?? 0);
      for (const each of [question, grown, a, b, prize, seats, hint])
        expect(each.x + each.width).toBeLessThan(edge);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBe(0);

      // One line typed after another grows it as it goes.
      await field.press("End");
      await field.pressSequentially("\n再想想");
      expect((await box("背景故事")).height).toBeGreaterThan(grown.height);
      await field.fill("船".repeat(61));
      await expect(first.getByText("61 / 60")).toHaveClass(/text-danger/);
      await next(page).click();
      await expect(field).toHaveAttribute("aria-invalid", "true");
      // Two rounds of it, saved: its line breaks with it.
      await field.fill(text);
      await page.getByRole("button", { name: "删掉回合 4" }).click();
      await page.getByRole("button", { name: "删掉回合 3" }).click();
      for (const n of [1, 2]) {
        await fillSides(page, n);
        await timeBox(page, n).fill(local(tomorrow(19 + n)));
      }
      await next(page).click();
      await expect(page.locator("#hb-title")).toBeVisible();
      await page.getByRole("button", { name: "存草稿" }).first().click();
      await expect.poll(() => asked.saved.length).toBe(1);
      expect(asked.saved[0]?.activity.judge).toMatchObject({
        params: { rounds: [{ background: text }, { question: "往哪边走？" }] },
      });
    });
  });

test("时间接着往下排：前两个填好、离开那一格，后面空着的按同样的间隔补上；改前面的不动后面的，清空的不马上补回来，加一行从最后两个接着", async ({
  page,
}) => {
  await mockJudge(page, story);
  await toFill(page);
  const at = tomorrow(20);
  const hour = 3_600_000;
  await timeBox(page, 1).fill(local(at));
  await timeBox(page, 2).fill(local(at + hour));
  // Not while it is still typed: 21:00 may be on its way to 21:30.
  await expect(timeBox(page, 3)).toHaveValue("");
  // A focus sent again with no blur between is still the same visit.
  await timeBox(page, 2).dispatchEvent("focusin");
  await timeBox(page, 2).fill(local(at + 1.5 * hour));
  await card(page, 2).getByLabel("第 2 行的题目").focus();
  await expect(timeBox(page, 3)).toHaveValue(local(at + 3 * hour));
  await expect(timeBox(page, 4)).toHaveValue(local(at + 4.5 * hour));

  // One filled in like that changes as any other; none after it moves.
  await timeBox(page, 3).fill(local(at + 4 * hour));
  await timeBox(page, 2).fill(local(at + 2 * hour));
  await timeBox(page, 1).fill(local(at + 0.5 * hour));
  await timeBox(page, 1).blur();
  await expect(timeBox(page, 3)).toHaveValue(local(at + 4 * hour));
  await expect(timeBox(page, 4)).toHaveValue(local(at + 4.5 * hour));

  // Cleared, it stays so, whatever is changed above it.
  await timeBox(page, 4).fill("");
  await timeBox(page, 4).blur();
  await expect(timeBox(page, 4)).toHaveValue("");
  await timeBox(page, 2).fill(local(at + 3 * hour));
  await timeBox(page, 2).blur();
  await expect(timeBox(page, 4)).toHaveValue("");
  // The fifth goes on from the second and third, an hour apart, the
  // fourth's place left free.
  await page.getByRole("button", { name: "加一行" }).click();
  await expect(timeBox(page, 5)).toHaveValue(local(at + 6 * hour));
  await expect(timeBox(page, 4)).toHaveValue("");

  // The second set anew says it again.
  await timeBox(page, 2).fill("");
  await timeBox(page, 2).blur();
  await timeBox(page, 2).fill(local(at + 1 * hour));
  await timeBox(page, 2).blur();
  await expect(timeBox(page, 4)).toHaveValue(local(at + 4.5 * hour));
});

test("320 宽：揭晓时间不比同一张卡里的别的格子宽；用键盘删掉最后一张卡，焦点到前一张的删掉", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await mockJudge(page, story);
  await toFill(page);
  const right = async (label: string) => {
    const box = await page.getByLabel(label).boundingBox();
    if (!box) throw new Error(`${label} is not drawn`);
    return box.x + box.width;
  };
  await timeBox(page, 4).fill(local(tomorrow(20)));
  expect(await right("第 4 行的揭晓时间")).toBeLessThanOrEqual(
    await right("第 4 行的题目"),
  );

  // Its button goes with it; an earlier one's is taken by the next card's.
  const removal = (n: number) =>
    page.getByRole("button", { name: `删掉回合 ${n}` });
  await removal(4).focus();
  await page.keyboard.press("Enter");
  await expect(card(page, 4)).toHaveCount(0);
  await expect(removal(3)).toBeFocused();
  await removal(1).focus();
  await page.keyboard.press("Enter");
  await expect(card(page, 3)).toHaveCount(0);
  await expect(removal(1)).toBeFocused();
});

test("比上一行早的时间在那一格下面写黄字，不拦", async ({ page }) => {
  const asked = await mockJudge(page, story);
  await toFill(page);
  const at = tomorrow(20);
  for (const n of [1, 2, 3, 4]) await fillSides(page, n);
  await timeBox(page, 1).fill(local(at));
  await timeBox(page, 2).fill(local(at - 60_000));
  await expect(early(page, 2)).toBeVisible();
  await expect(timeBox(page, 2)).toHaveAccessibleDescription("比上一行早");
  // Under its own field, and nothing goes on from a gap like that.
  const [field, words] = await Promise.all([
    timeBox(page, 2).boundingBox(),
    early(page, 2).boundingBox(),
  ]);
  expect(words?.y).toBeGreaterThan((field?.y ?? 0) + 20);
  await timeBox(page, 2).blur();
  await expect(timeBox(page, 3)).toHaveValue("");
  await timeBox(page, 2).fill(local(at));
  await expect(early(page, 2, "和上一行一样")).toBeVisible();
  await timeBox(page, 2).fill(local(at + 600_000));
  await timeBox(page, 2).blur();
  await expect(card(page, 2)).not.toContainText("上一行");
  await expect(timeBox(page, 4)).toHaveValue(local(at + 1_800_000));
  await timeBox(page, 4).fill(local(at));
  await expect(early(page, 4)).toBeVisible();
  // It stops no one: check() was asked, and the next step comes.
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  await expect.poll(() => asked.fills.length).toBeGreaterThan(0);
});

test.describe("换夏令时的地方", () => {
  test.use({ timezoneId: "America/New_York" });

  test("间隔按真正过了多久算，不按钟面；2100 年以后的不补", async ({
    page,
  }) => {
    await mockJudge(page, story);
    await toFill(page);
    // The clocks go on an hour in the night of 2027-03-14.
    await timeBox(page, 1).fill("2027-03-12T20:00");
    await timeBox(page, 2).fill("2027-03-13T20:00");
    await timeBox(page, 2).blur();
    await expect(timeBox(page, 3)).toHaveValue("2027-03-14T21:00");
    await expect(timeBox(page, 4)).toHaveValue("2027-03-15T21:00");
    for (const n of [1, 2, 3, 4]) await timeBox(page, n).fill("");
    await timeBox(page, 1).fill("2050-01-01T00:00");
    await timeBox(page, 2).fill("2080-01-01T00:00");
    await timeBox(page, 2).blur();
    await expect(timeBox(page, 1)).toHaveValue("2050-01-01T00:00");
    await expect(timeBox(page, 3)).toHaveValue("");
  });
});

test("check() 知道几点开放、几点截止：现在开放不带开放时间；定时开放后带上它再问一次；同样的填法不重复问", async ({
  page,
}) => {
  const asked = await mockJudge(page);
  await toFill(page);
  const at = tomorrow(20);
  await fillRound(page, 1, at);
  await expect.poll(() => asked.fills.length).toBe(1);
  // Said as filled in, not as counted from now.
  expect(asked.fills[0]?.hongbao).toMatchObject({ deadline: { after: DAY } });
  expect(asked.fills[0]?.hongbao).not.toHaveProperty("opensAt");
  const answer = card(page, 1).getByLabel("第 1 行的答案");
  await answer.fill("上海");
  await expect.poll(() => asked.fills.length).toBe(2);
  await answer.fill("北京");
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  expect(asked.order).toEqual(["fill", "fill"]);

  await openAt(page, at - 3_600_000);
  await expect.poll(() => asked.fills.length).toBe(3);
  expect(asked.fills[2]?.hongbao).toMatchObject({
    opensAt: at - 3_600_000,
    deadline: { after: DAY },
  });
});

/** 定时开放, set to this time from 保存并开放's arrow. */
async function openAt(page: Page, at: number) {
  await page.getByRole("button", { name: "更多开放方式" }).first().click();
  await page.getByRole("menuitem", { name: /开放/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "定时开放" });
  await dialog.locator("#hb-schedule-at").fill(local(at));
  await dialog.getByRole("button", { name: "好" }).click();
  await expect(dialog).toBeHidden();
}

test("有时间参数：开放时间最后才选，check() 说不行也能下一步、存草稿，不能开放；每一条都写在第一张卡上面", async ({
  page,
}) => {
  const asked = await mockJudge(page);
  const at = tomorrow(20);
  const late = "第 1 回合要在截止以前收答案";
  asked.problems = ({ hongbao }) =>
    hongbao.opensAt === undefined
      ? [
          { key: "rounds", message: late },
          { key: "rounds", message: "每回合至少隔 10 分钟" },
        ]
      : [];
  await toFill(page);
  await fillRound(page, 1, at);
  // As it is filled, over the cards, each of them.
  const said = page.getByText(late, { exact: true });
  await expect(said).toBeVisible();
  await expect(page.getByText("每回合至少隔 10 分钟")).toBeVisible();
  const [above, under] = await Promise.all([
    said.boundingBox(),
    card(page, 1).boundingBox(),
  ]);
  expect(above?.y).toBeLessThan(under?.y ?? 0);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => asked.saved.length).toBe(1);

  // Not opened with them: back at the cards.
  await page.getByRole("button", { name: "保存并开放" }).first().click();
  await expect(card(page, 1)).toBeVisible();
  await expect(page.locator("#hb-title")).toHaveCount(0);
  await expect(said).toBeInViewport();
  expect(asked.saved).toHaveLength(1);
  // The time it opens at chosen, check() lets them through.
  await next(page).click();
  await openAt(page, at - 3_600_000);
  await expect.poll(() => asked.fills.at(-1)?.hongbao.opensAt).toBeTruthy();
  await page.getByRole("button", { name: "保存并定时" }).first().click();
  await expect.poll(() => asked.saved.length).toBe(2);
});

test("一分钟以前问的，开放前再问一次；刚问过的不再问", async ({ page }) => {
  await page.clock.install();
  const asked = await mockJudge(page);
  const late = "第 1 回合要在开放以后收答案";
  let passed = true;
  asked.problems = () => (passed ? [] : [{ key: "rounds", message: late }]);
  await toFill(page);
  await fillRound(page, 1, tomorrow(20));
  await page.clock.runFor(1_000);
  await expect.poll(() => asked.fills.length).toBe(1);
  await next(page).click();
  const open = page.getByRole("button", { name: "保存并开放" }).first();
  await open.click();
  await expect.poll(() => asked.saved.length).toBe(1);
  expect(asked.order).toEqual(["fill", "save"]);

  // A minute on it asks, and stops at what check() says by now.
  passed = false;
  await page.clock.fastForward(61_000);
  await open.click();
  await expect.poll(() => asked.checks.length).toBe(1);
  await expect(card(page, 1)).toBeVisible();
  // Over the cards; 还有 1 处要改 lists it too, for as long as it shows.
  await expect(
    page.locator("[data-note-above]").getByText(late, { exact: true }),
  ).toBeVisible();
  expect(asked.saved).toHaveLength(1);
  // Known to be wrong: not asked again within the minute, but after it.
  await next(page).click();
  await open.click();
  await expect(card(page, 1)).toBeVisible();
  expect(asked.checks).toHaveLength(1);
  passed = true;
  await page.clock.fastForward(61_000);
  await next(page).click();
  await open.click();
  await expect.poll(() => asked.saved.length).toBe(2);
  expect(asked.order).toEqual(["fill", "save", "check", "check", "save"]);
});

/** The params with the rounds everyone's to see. */
const listed = params.map((item) =>
  item.type === "table" ? { ...item, revealAtEnd: false } : item,
);

/** A 红包 on the 判定器, as its sender reads it: its times at `at`. */
function managed(at: number, more: Partial<ManagedActivity>): ManagedActivity {
  return {
    id: SENT,
    title: "今晚答题",
    rewardType: "ldc",
    participationMode: "code",
    funding: "balance",
    forceDedicated: false,
    status: "active",
    version: 3,
    createdAt: deployedAt,
    openedAt: deployedAt,
    deadlineAt: new Date(at + DAY).toISOString(),
    topicUrl: null,
    totalCount: 5,
    claimedCount: 0,
    author: {
      id: member.id,
      username: member.username,
      displayName: member.displayName,
      avatarUrl: null,
    },
    judgePassed: true,
    judgeSource: {
      author: { username: "maker", displayName: "做题家", avatarUrl: null },
      featured: true,
      bySiteOwner: false,
      basedOn: null,
      listed: true,
      takenDown: false,
      newer: null,
      declarations: declared(listed),
      network: null,
    },
    config: {
      ...emptyActivityInput(),
      title: "今晚答题",
      participationMode: "code",
      funding: "balance",
      money: { mode: "code", totalAmount: "5.00", count: 5, minEach: "0.01" },
      judge: {
        prompt: "",
        code,
        tests: "",
        judgeId: JUDGE,
        version: 2,
        params: {
          drawAt: at,
          rounds: [
            {
              question: "中国的首都是哪里？",
              answer: "北京",
              other: null,
              closesAt: at,
              prize: 100,
            },
          ],
        },
      },
    },
    ...more,
  };
}

/** Its reads: its sender's, and its page's, with the params it shows. */
async function mockSent(
  page: Page,
  activity: ManagedActivity,
  shown: PublicJudge["params"] = listed.map((param) => ({
    param,
    value: activity.config.judge?.params?.[param.key] ?? null,
  })),
) {
  const { title, status, author, openedAt, deadlineAt } = activity;
  await page.route(`**/api/me/activities/${SENT}**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith(SENT)) return route.fulfill({ json: { activity } });
    if (pathname.endsWith("/claims"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    if (pathname.endsWith("/code-failures"))
      return route.fulfill({
        json: {
          items: [],
          failuresInRow: 0,
          failuresToPause: 5,
          pausedAt: null,
        },
      });
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  await page.route(`**/api/activities/${SENT}**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith("/participation"))
      return route.fulfill({ json: { claim: null, registration: null } });
    if (pathname.endsWith("/recipients"))
      return route.fulfill({
        json: {
          items: [],
          nextCursor: null,
          titles: { highestClaimIds: [], lowestClaimIds: [] },
        },
      });
    if (!pathname.endsWith(SENT))
      return route.fulfill({ status: 404, json: { error: {} } });
    return route.fulfill({
      json: {
        activity: {
          id: SENT,
          title,
          rewardType: "ldc",
          participationMode: "code",
          funding: "balance",
          status,
          author,
          forceDedicated: false,
          topicUrl: null,
          openedAt,
          deadlineAt,
          quantity: { mode: "exact", total: 5, claimed: 0, remaining: 5 },
          reward: {
            mode: "code",
            totalAmount: "5.00",
            count: 5,
            minEach: "0.01",
          },
          beforeInfo: "",
          ...(activity.scheduledOpenAt
            ? { scheduledOpenAt: activity.scheduledOpenAt }
            : {}),
          judge: {
            protocol: JUDGE_PROTOCOL,
            prompt: "",
            fingerprint,
            seedCommitment: "ab".repeat(32),
            judged: 0,
            params: shown,
          },
        } satisfies PublicActivity,
      },
    });
  });
}

test("定了时的在编辑页不再问 check()，那时说得对的以后也许过了", async ({
  page,
}) => {
  const asked = await mockJudge(page);
  const at = tomorrow(20);
  await mockSent(
    page,
    managed(at, {
      status: "draft",
      openedAt: null,
      deadlineAt: null,
      scheduledOpenAt: new Date(at).toISOString(),
    }),
  );
  await openApp(page, `/🧧/${encodeActivityEmoji(SENT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await expect(card(page, 1).getByLabel("第 1 行的收答案到")).toHaveValue(
    local(at),
  );
  // Longer than typing rests before it is asked.
  await page.waitForTimeout(1_200);
  expect(asked.order).toEqual([]);
});

test("再发一个：公开的参数照旧，时间要重新填", async ({ page }) => {
  await mockJudge(page, listed);
  await mockSent(
    page,
    managed(tomorrow(20) - 3 * DAY, {
      status: "ended",
      openedAt: new Date(Date.now() - 3 * DAY).toISOString(),
    }),
  );
  await openApp(page, `/new?from=${SENT}`);
  await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
  await toParams(page);
  await expect(page.locator("#hb-param-drawAt")).toHaveValue("");
  const row = card(page, 1);
  await expect(row.getByLabel("第 1 行的题目")).toHaveValue(
    "中国的首都是哪里？",
  );
  await expect(row.getByLabel("第 1 行的收答案到")).toHaveValue("");
  await next(page).click();
  await expect(
    page.getByText("请填写第 1 行的收答案到", { exact: true }),
  ).toBeVisible();
});

test("再发一个：先公开了几行的表不带，一行都不带", async ({ page }) => {
  await mockJudge(page);
  const sent = managed(tomorrow(20), {});
  const rounds = params.find((item) => item.key === "rounds");
  if (!rounds) throw new Error("ROUNDS_MISSING");
  await mockSent(page, sent, [
    {
      param: rounds,
      value: sent.config.judge?.params?.rounds,
      partial: true,
    },
  ]);
  await openApp(page, `/new?from=${SENT}`);
  await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
  await toParams(page);
  // Only the default's empty card.
  await expect(card(page, 1).getByLabel("第 1 行的题目")).toHaveValue("");
  await expect(card(page, 1).getByLabel("第 1 行的答案")).toHaveValue("");
  await expect(card(page, 2)).toHaveCount(0);
});

test("判定器页写参数是时间；红包页的参数写几点，不是一串数字", async ({
  page,
}) => {
  await mockJudge(page, listed);
  await openApp(page, `/judges/${JUDGE}`);
  await expect(page.getByText("开奖时间（时间，选填）")).toBeVisible();

  const at = tomorrow(20);
  await mockSent(page, managed(at, {}));
  await openApp(page, `/🧧/${encodeActivityEmoji(SENT)}`);
  await page.locator("#code-entry").click();
  const dialog = page.getByRole("dialog", { name: "判定器" });
  await expect(dialog.getByText("开奖时间：明天 20:00")).toBeVisible();
  await dialog.getByText("回合：1 项").click();
  await expect(dialog.getByText("收答案到：明天 20:00")).toBeVisible();
  await expect(dialog).not.toContainText(String(at));
});
