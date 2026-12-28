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
  await expect(page.getByText(late, { exact: true })).toBeVisible();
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

/** Its reads: its sender's, and its page's. */
async function mockSent(page: Page, activity: ManagedActivity) {
  const { title, status, author, openedAt, deadlineAt, config } = activity;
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
            params: listed.map((param) => ({
              param,
              value: config.judge?.params?.[param.key] ?? null,
            })),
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
