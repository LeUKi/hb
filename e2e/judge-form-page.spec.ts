import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { devices, expect, type Frame, type Page, test } from "@playwright/test";
import {
  emptyActivityInput,
  encodeActivityEmoji,
  JUDGE_PROTOCOL,
  type JudgeDeclarations,
  type JudgeForm,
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

// 用网页填参数 (docs/judge-wake-design.md §7.2): a 判定器's own page in the
// 参数 step, against a mocked API; the page is served by the test, on the
// site's own SDK.

const JUDGE = "77777777-8888-4999-8aaa-bbbbbbbbbbbc";
const DRAFT = "88888888-9999-4aaa-8bbb-ccccccccccce";
const HOST = "form.example.com";
const PAGE = `https://${HOST}/fill`;
const SECRET = "sk-e2e-never-to-the-page";
const ADDRESS = "https://worker.example.net/";
const code = "export function judge() { return { ok: false }; }";
const fingerprint = createHash("sha256").update(code).digest("hex");
const deployedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
const member: MockUser = { ...viewer, balance: true, balancePlus: true };

const HOUR = 3_600_000;
/** An hour from now or so, to the minute. */
const soon = Math.ceil(Date.now() / HOUR) * HOUR + HOUR;

const params: JudgeParam[] = [
  {
    key: "level",
    label: "难度",
    type: "choice",
    options: [
      { value: "easy", label: "简单" },
      { value: "hard", label: "难", set: { bonus: 500 } },
    ],
    default: "easy",
  },
  { key: "question", label: "题目", type: "text", maxLength: 20 },
  { key: "bonus", label: "首个答对加", type: "money", default: 100 },
  { key: "tries", label: "每人几次", type: "integer", min: 1, default: 3 },
  { key: "closesAt", label: "公布时间", type: "time", required: false },
  { key: "hints", label: "给提示", type: "switch", default: true },
  {
    key: "rounds",
    label: "加时题",
    type: "table",
    required: false,
    columns: [
      { key: "question", label: "题目", type: "text" },
      { key: "prize", label: "小奖", type: "money", required: false },
    ],
    default: [{ question: "谁最晚睡？", prize: null }],
  },
];

/** What only the site asks for. */
const siteOnly: JudgeParam[] = [
  { key: "server", label: "服务地址", type: "url", required: false },
  {
    key: "apiKey",
    label: "接口密钥",
    type: "key",
    to: ADDRESS,
    required: false,
  },
];

const declared = (
  form: JudgeForm | null,
  list: JudgeParam[] = params,
): JudgeDeclarations => ({
  meta: null,
  params: list,
  hongbao: { total: { default: 500 } },
  check: true,
  form,
});

const judge = (declarations: JudgeDeclarations): JudgePage => ({
  id: JUDGE,
  name: "今晚一题",
  description: "一题定输赢，答对平分",
  author: { username: "maker", displayName: "做题家", avatarUrl: null },
  basedOn: null,
  featured: false,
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
    declarations,
    network: null,
    code,
  },
  versions: [{ n: 2, deployedAt, opened: 3 }],
});

type Said = {
  values: Record<string, unknown>;
  problems: { key: string; message: string }[];
  hongbao: {
    title: string;
    total: number | null;
    unit: string;
    step: string;
    opensAt: number | null;
    endsAt: number | null;
  };
  version: number | null;
  theme: string;
};
type FormWindow = {
  hb: {
    form(): Promise<Said | null>;
    ready(): Promise<unknown>;
    setParams(values: unknown): Promise<{ problems: Said["problems"] }>;
    on(kind: "form", listener: (form: Said) => void): () => void;
  };
  /** Each hb.on("form"), and every message as it came. */
  told: Said[];
  heard: string[];
};

/** A page an author might write: a few fields of its own over the SDK. */
const formPage = (site: string) => `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>出题</title>
<style>
  :root { --ink:#1d1b19; --soft:#6f6a64; --line:#e4dfd9; --card:#faf7f3; --paper:#fff }
  :root[data-theme=dark] { --ink:#f3efea; --soft:#a59f98; --line:#3a3633; --card:#262321; --paper:#1a1817; color-scheme:dark }
  body { margin:0; padding:20px; background:var(--paper); color:var(--ink); font:15px/1.6 system-ui,sans-serif }
  h1 { font-size:20px; margin:0 } p { margin:2px 0 16px; color:var(--soft); font-size:13px }
  label { display:block; margin:14px 0 6px; font-size:13px; color:var(--soft) }
  input { box-sizing:border-box; width:100%; padding:10px 12px; border:1px solid var(--line); border-radius:10px; background:var(--card); color:inherit; font:inherit }
  .levels { display:grid; grid-template-columns:1fr 1fr; gap:10px }
  .levels button { padding:16px; border:1px solid var(--line); border-radius:14px; background:var(--card); color:inherit; font:inherit }
  .levels button[aria-pressed=true] { border-color:#c8352b; box-shadow:0 0 0 1px #c8352b }
  #wrong { margin-top:16px; color:#c8352b; font-size:13px; white-space:pre-line }
</style>
<h1>今晚出什么题？</h1><p id="sum"></p>
<div class="levels"><button data-level="easy">简单<br>大家都能答</button><button data-level="hard">难<br>首个答对加 5</button></div>
<label for="question">题目</label><input id="question" autocomplete="off">
<label for="bonus">首个答对加（LDC）</label><input id="bonus" inputmode="decimal" autocomplete="off">
<div id="wrong"></div>
<script src="${site}/sdk/v1.js"></script>
<script>
  window.told = [];
  window.heard = [];
  addEventListener("message", (event) => heard.push(JSON.stringify(event.data)));
  const $ = (id) => document.getElementById(id);
  const wrong = (problems) => { $("wrong").textContent = problems.map((each) => each.message).join("\\n"); };
  const draw = ({ values, problems, hongbao, theme }) => {
    document.documentElement.dataset.theme = theme;
    $("sum").textContent = hongbao.total === null ? "奖池还没填" : "奖池 " + hongbao.total / 100 + " " + hongbao.unit;
    if (document.activeElement !== $("question")) $("question").value = values.question ?? "";
    if (document.activeElement !== $("bonus")) $("bonus").value = typeof values.bonus === "number" ? values.bonus / 100 : (values.bonus ?? "");
    for (const button of document.querySelectorAll("[data-level]")) button.setAttribute("aria-pressed", String(button.dataset.level === values.level));
    wrong(problems);
  };
  const set = (values) => hb.setParams(values).then(({ problems }) => wrong(problems));
  hb.form().then((form) => form && draw(form));
  hb.on("form", (form) => { told.push(form); draw(form); });
  $("question").addEventListener("input", (event) => set({ question: event.target.value }));
  $("bonus").addEventListener("input", ({ target: { value } }) => set({ bonus: value === "" ? null : Math.round(Number(value) * 100) }));
  for (const button of document.querySelectorAll("[data-level]"))
    button.addEventListener("click", () => set({ level: button.dataset.level }).then(() => hb.form()).then(draw));
</script></html>`;

/** The same, handing its boxes over only as they are left (`change`). */
const onLeaving = (site: string) =>
  formPage(site).replaceAll(
    'addEventListener("input"',
    'addEventListener("change"',
  );

type Setup = {
  form?: JudgeForm | null;
  params?: JudgeParam[];
  /** The page's own HTML, in place of formPage. */
  html?: (site: string) => string;
  /** 附带网页's switch. */
  pages?: boolean;
  /** Accepted in this browser before. */
  accepted?: boolean;
  problem?: string | null;
};

async function mock(page: Page, setup: Setup = {}) {
  const {
    form = { page: PAGE, plain: true },
    params: list = params,
    html = formPage,
    pages = true,
    accepted = true,
    problem = null,
  } = setup;
  const declarations = declared(form, list);
  const seen = {
    declarations,
    loads: 0,
    referrers: [] as (string | undefined)[],
    asked: [] as string[],
    fills: [] as JudgeParamsFillInput[],
    saved: [] as { activity: { judge?: Record<string, unknown> } }[],
    /** check()'s word on what is asked. */
    problems: (_: JudgeParamsFillInput) => [] as Said["problems"],
    problem,
    /** Asked too often: no word on the page. */
    limited: false,
  };
  // The SDK comes from this machine's dev server (hb.lafi.sh is not asked).
  await page.context().grantPermissions(["local-network-access"]);
  await mockSession(page, member);
  if (accepted)
    await page.addInitScript((host) => {
      if (location.hostname !== host)
        localStorage.setItem("hb.form-sites", JSON.stringify([host]));
    }, HOST);
  await page.route("**/api/me/balance/hongbao", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        available: true,
        availableMinor: 1_000_000,
        code: { deploysLeft: 7, deployLimit: 10 },
        ...(pages ? { page: true, pageEnabled: true } : {}),
      },
    }),
  );
  await page.route("**/api/me/attached-page/check**", (route) => {
    seen.asked.push(new URL(route.request().url()).search);
    if (seen.limited)
      return route.fulfill({
        status: 429,
        json: { error: { code: "RATE_LIMITED", message: "太频繁了。" } },
      });
    return route.fulfill({
      json: {
        embeddable: seen.problem ? "unknown" : "yes",
        problem: seen.problem,
      },
    });
  });
  await page.route("**/api/judges**", (route) => {
    const { pathname } = new URL(route.request().url());
    return pathname === `/api/judges/${JUDGE}`
      ? route.fulfill({ json: { judge: judge(declarations) } })
      : route.fulfill({ status: 404, json: { error: {} } });
  });
  await page.route("**/api/me/judges**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.endsWith("/versions/2/fill"))
      return pathname === "/api/me/judges"
        ? route.fulfill({ json: { items: [] } })
        : route.fulfill({ status: 404, json: { error: {} } });
    const body = route.request().postDataJSON() as JudgeParamsFillInput;
    seen.fills.push(body);
    return route.fulfill({
      json: { problems: seen.problems(body), explanation: null },
    });
  });
  // What was sent is all a test looks at: refused, so the form stays.
  await page.route("**/api/activities", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    seen.saved.push(route.request().postDataJSON());
    return route.fulfill({
      status: 400,
      json: { error: { code: "INVALID_REQUEST", message: "这次先不存。" } },
    });
  });
  await page.route(`https://${HOST}/**`, (route) => {
    seen.loads += 1;
    seen.referrers.push(route.request().headers().referer);
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: html(new URL(page.url()).origin),
    });
  });
  return seen;
}

async function toFill(page: Page) {
  // A visit of its own, not a reload of the last one's entry.
  await page.goto("about:blank");
  await openApp(page, `/new?judge=${JUDGE}`);
  await expect(page.getByText("@maker · 第 2 版")).toBeVisible();
  await toParams(page);
}

const next = (page: Page) =>
  page.getByRole("button", { name: "下一步" }).first();
const element = (page: Page) => page.locator(`iframe[title='${HOST} 的网页']`);
const inside = (page: Page) =>
  page.frameLocator(`iframe[title='${HOST} 的网页']`);

/** The page's frame, once the site has shown it. */
async function shownFrame(page: Page): Promise<Frame> {
  await expect(inside(page).getByText("今晚出什么题？")).toBeVisible();
  await expect(element(page)).not.toHaveAttribute("inert");
  const frame = page.frames().find((each) => each.url().startsWith(PAGE));
  if (!frame) throw new Error("PAGE_FRAME_MISSING");
  return frame;
}

const openButton = (page: Page) =>
  page.getByRole("button", { name: "打开网页", exact: true });

/** 打开网页 pressed: its window, and the page in it. */
async function openFrame(page: Page): Promise<Frame> {
  await openButton(page).click();
  return shownFrame(page);
}

/** 完成: the step again, what is in the page still there but out of sight. */
async function done(page: Page) {
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await expect(element(page)).toBeHidden();
}

const formOf = (frame: Frame) =>
  frame.evaluate(() => (window as unknown as FormWindow).hb.form());
/** What hb.setParams() came to: its problems, or why it was refused. */
const setParams = (frame: Frame, values: unknown) =>
  frame.evaluate(
    (given) =>
      (window as unknown as FormWindow).hb.setParams(given).then(
        ({ problems }) => ({ problems }),
        (error: Error & { code?: string }) => ({
          refused: error.message,
          code: error.code,
        }),
      ),
    values,
  );

test("第一次先问：写明是谁的、看得到什么，点打开才加载；答应过的网站下次直接打开，和附带网页分开记", async ({
  page,
}) => {
  const seen = await mock(page, { accepted: false });
  await toFill(page);
  const ask = page.getByRole("region", { name: "打开填参数的网页？" });
  await expect(ask).toContainText(
    `${HOST} 不是红包站的网页，是判定器作者 @maker 用来填参数的。它能看到你的 IP 和浏览器信息，还有这个红包的标题、金额、时间和参数。`,
  );
  // Its site over it all along; nothing asked of that site yet.
  await expect(
    page.locator("#hb-params-page").getByText(HOST, { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "刷新" })).toHaveCount(0);
  await expect(element(page)).toHaveCount(0);
  expect(seen.loads).toBe(0);
  // One press: its window opens with it.
  await ask.getByRole("button", { name: "打开" }).click();
  await shownFrame(page);
  await expect(ask).toHaveCount(0);
  expect(seen.loads).toBe(1);
  // Told which site it is in, not which form.
  expect(seen.referrers[0]).toBe(`${new URL(page.url()).origin}/`);
  expect(
    await page.evaluate(() => [
      localStorage.getItem("hb.form-sites"),
      localStorage.getItem("hb.page-sites"),
    ]),
  ).toEqual([JSON.stringify([HOST]), null]);

  await page.getByRole("button", { name: "刷新" }).click();
  await expect.poll(() => seen.loads).toBe(2);
  await shownFrame(page);

  await toFill(page);
  await expect(ask).toHaveCount(0);
  await openFrame(page);
});

test("网页拿到表单里的值和前面填的金额，改了存草稿就带上；换步骤回来还在；没有普通表单可换，以前写了 plain 的也一样", async ({
  page,
}) => {
  const seen = await mock(page);
  await toFill(page);
  const frame = await openFrame(page);
  const first = await formOf(frame);
  expect(first).toMatchObject({
    values: {
      level: "easy",
      question: null,
      bonus: 100,
      tries: 3,
      closesAt: null,
      hints: true,
      rounds: [{ question: "谁最晚睡？", prize: null }],
    },
    problems: [{ key: "question", message: "请填写题目" }],
    hongbao: { total: 500, unit: "🐟", step: "0.01", opensAt: null },
    version: 2,
    theme: "light",
  });
  expect(first?.hongbao.title).toBeTruthy();
  const day = (first?.hongbao.endsAt ?? 0) - Date.now();
  expect(Math.abs(day - 24 * HOUR)).toBeLessThan(HOUR);
  await expect(inside(page).getByText("奖池 5 🐟")).toBeVisible();
  // None of the site's own fields beside it; what is not filled is said.
  await expect(page.locator("#hb-param-question")).toHaveCount(0);
  const left = page.getByText("还没填好：请填写题目");
  await expect(left).toBeVisible();

  // Typed in the page, letter by letter.
  await inside(page).locator("#question").pressSequentially("月亮离我们多远？");
  await expect(left).toBeHidden();
  await inside(page).locator("#bonus").fill("2.5");
  expect(
    await setParams(frame, {
      closesAt: soon + 12_345,
      hints: false,
      rounds: [{ prize: 50, question: "谁先笑？" }, { question: "谁最高？" }],
    }),
  ).toEqual({ problems: [] });

  await done(page);
  // `plain: true`, as mocked, once put 改用普通表单 here.
  await expect(page.getByRole("button", { name: /改用/ })).toHaveCount(0);
  await page.getByRole("button", { name: /^第 3 步 发多少/ }).click();
  await expect(page.locator("#hb-code-total")).toBeVisible();
  await next(page).click();
  const again = await openFrame(page);
  expect((await formOf(again))?.values).toEqual({
    level: "easy",
    question: "月亮离我们多远？",
    bonus: 250,
    tries: 3,
    // To the minute, as the site keeps it.
    closesAt: soon,
    hints: false,
    rounds: [
      { question: "谁先笑？", prize: 50 },
      { question: "谁最高？", prize: null },
    ],
  });
  await expect(inside(page).locator("#question")).toHaveValue(
    "月亮离我们多远？",
  );
  await done(page);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => seen.saved.length).toBe(1);
  expect(seen.saved[0]?.activity.judge).toMatchObject({
    judgeId: JUDGE,
    params: {
      question: "月亮离我们多远？",
      bonus: 250,
      tries: 3,
      closesAt: soon,
    },
  });
});

test("前面改了金额，网页拿到新的；下一步拦住时停在网页那张卡片，写明第一处", async ({
  page,
}) => {
  await mock(page);
  await toFill(page);
  await next(page).click();
  const left = page.getByText("还没填好：请填写题目");
  await expect(left).toHaveClass(/text-danger/);
  await expect(page.locator("#hb-params-page")).toBeFocused();
  await expect(page.locator("#hb-title")).toHaveCount(0);

  await page.getByRole("button", { name: /^第 3 步 发多少/ }).click();
  await page.locator("#hb-code-total").fill("88");
  await next(page).click();
  const frame = await openFrame(page);
  await expect(inside(page).getByText("奖池 88 🐟")).toBeVisible();
  expect((await formOf(frame))?.hongbao.total).toBe(8800);
});

test("hb.on(form)：选项带出来的、check() 后来说的会告诉网页，自己刚写的不重复说", async ({
  page,
}) => {
  const seen = await mock(page);
  const tooFew = "难的题至少给 5 次";
  seen.problems = ({ params: given }) =>
    given.level === "hard" ? [{ key: "tries", message: tooFew }] : [];
  await toFill(page);
  const frame = await openFrame(page);
  const told = () =>
    frame.evaluate(() => (window as unknown as FormWindow).told);
  await setParams(frame, { question: "几点了？" });
  await setParams(frame, { tries: 4 });
  await expect.poll(() => seen.fills.length).toBeGreaterThan(0);
  expect(await told()).toEqual([]);

  // A choice sets others, as its button in the site's own form would.
  await setParams(frame, { level: "hard" });
  await expect.poll(async () => (await told())[0]?.values.bonus).toBe(500);
  await expect
    .poll(async () => (await told()).at(-1)?.problems)
    .toEqual([{ key: "tries", message: tooFew }]);
  await expect(page.getByText(`还没填好（每人几次）：${tooFew}`)).toBeVisible();
  // Set along with it, that one stands.
  await setParams(frame, { level: "easy" });
  await setParams(frame, { level: "hard", bonus: 300 });
  expect((await formOf(frame))?.values.bonus).toBe(300);
});

test("hb.setParams 不收的说得出为什么，一项不对整次都不改", async ({
  page,
}) => {
  await mock(page, { params: [...params, ...siteOnly] });
  await toFill(page);
  const frame = await openFrame(page);
  const before = (await formOf(frame))?.values;
  for (const [given, why] of [
    [{ nope: 1 }, "这个判定器没有 nope 这个参数"],
    [{ server: ADDRESS }, "服务地址是地址，只能在红包站上填"],
    [{ apiKey: SECRET }, "接口密钥是密钥，只能在红包站上填"],
    [{ question: "好题", tries: true }, "每人几次要写整数"],
    [{ question: 5 }, "题目要写文字"],
    [{ bonus: 1.5 }, "首个答对加是金额，要写整数：多少个 0.01 LDC"],
    // A box's text: 50 LDC in the site's own form, not the 0.50 a page means by 50.
    [
      { bonus: "50" },
      "首个答对加是金额，要写数字，不能写文字：多少个 0.01 LDC",
    ],
    [{ closesAt: "明天" }, "公布时间是时间，要写毫秒数"],
    // The site's own form could not draw it.
    [{ closesAt: Number.MAX_SAFE_INTEGER }, "公布时间要在 2000–2100 年之间"],
    [{ hints: "是" }, "给提示是开关，要写 true 或 false"],
    [{ rounds: "一行" }, "加时题要写成数组"],
    [{ rounds: [{ answer: "" }] }, "加时题第 1 行没有 answer 这一列"],
    [{ rounds: [{ question: 1 }] }, "加时题第 1 行的题目要写文字"],
    [{ question: "字".repeat(6000) }, "一次最多 16 KB"],
  ] as const)
    expect(await setParams(frame, given)).toEqual({
      refused: `hb.setParams：${why}`,
      code: "bad_params",
    });
  expect(await setParams(frame, [])).toMatchObject({
    refused: "hb.setParams：要写成 { 参数的 key: 值 }",
  });
  expect((await formOf(frame))?.values).toEqual(before);
  // Wrong for the 判定器 but a value all the same: taken, and said.
  expect(
    await setParams(frame, { tries: 0, question: "字".repeat(21) }),
  ).toEqual({
    problems: [
      { key: "question", message: "题目最多 20 个字" },
      { key: "tries", message: "每人几次最小是 1" },
    ],
  });
});

test("密钥和地址由红包站在网页下面问，网页从头到尾拿不到", async ({ page }) => {
  const seen = await mock(page, { params: [...params, ...siteOnly] });
  await toFill(page);
  await page.locator("#hb-param-server").fill(ADDRESS);
  await page.locator("#hb-param-apiKey").fill(SECRET);
  const frame = await openFrame(page);
  await expect(page.locator("#hb-param-question")).toHaveCount(0);
  await setParams(frame, { question: "谁在敲门？" });
  const said = await formOf(frame);
  expect(Object.keys(said?.values ?? {})).toEqual(
    params.map((item) => item.key),
  );
  await expect.poll(() => seen.fills.length).toBeGreaterThan(0);
  await done(page);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => seen.saved.length).toBe(1);
  expect(seen.saved[0]?.activity.judge).toMatchObject({
    params: { question: "谁在敲门？", server: ADDRESS },
    keys: { apiKey: SECRET },
  });

  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  const again = await openFrame(page);
  await setParams(again, { question: "还是谁？" });
  const heard = await again.evaluate(
    () => (window as unknown as FormWindow).heard,
  );
  expect(heard.length).toBeGreaterThan(1);
  for (const message of heard) {
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain(ADDRESS);
    expect(message).not.toContain("apiKey");
  }
});

test("只是加载了、没调用 hb.form() 的网页不算：先一直是加载，12 秒后说没有反应，能刷新；关掉后卡片上也说，再打开就重新加载", async ({
  page,
}) => {
  // Waited out twice, 12 s each.
  test.setTimeout(60_000);
  let up = false;
  const seen = await mock(page, {
    html: (site) =>
      up
        ? formPage(site)
        : "<!doctype html><title>旧页</title><h1>旧的网页</h1>",
  });
  await toFill(page);
  await openButton(page).click();
  await expect(inside(page).getByText("旧的网页")).toBeAttached();
  await expect(page.getByLabel("正在加载")).toBeVisible();
  await expect(element(page)).toHaveAttribute("inert");
  const silent = page.getByText(
    "这个网页没有反应，可能打不开，也可能还没做好。",
  );
  const outside = page.getByText(
    "这个网页刚才没有反应。再打开试试；还不行，可以先存草稿，或者换一个判定器。",
  );
  await expect(silent).toBeHidden();
  await expect(silent).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByText("刷新试试；还不行，可以先存草稿，或者换一个判定器。"),
  ).toBeVisible();
  const box = page.getByRole("dialog", { name: "填参数" });
  await box.getByRole("button", { name: "刷新" }).last().click();
  await expect.poll(() => seen.loads).toBe(2);
  await expect(silent).toBeHidden();
  // The button pressed is gone: focus stays in the window, so Esc closes it.
  await expect(box.getByRole("button", { name: "刷新" }).first()).toBeFocused();
  await expect(silent).toBeVisible({ timeout: 15_000 });
  await done(page);
  await expect(outside).toBeVisible();
  await expect(page.locator("#hb-param-question")).toHaveCount(0);
  // Pressed again it is asked for again, not shown as it was.
  up = true;
  await openFrame(page);
  expect(seen.loads).toBe(3);
  await done(page);
  await expect(outside).toBeHidden();
});

test("网页挂着：挑好判定器就说，参数那一步也说，能再查一次；草稿照样能存；开那两步、网页接上了、刷新时都再查一次", async ({
  page,
}) => {
  const down = `这个判定器填参数的网页 ${HOST} 现在打不开`;
  const seen = await mock(page, { problem: down });
  await openApp(page, `/new?judge=${JUDGE}`);
  await expect(
    page.locator("#hb-judge-picked").getByText(`${down}，先不能开放。`),
  ).toBeVisible();
  expect(seen.asked[0]).toBe(`?url=${encodeURIComponent(PAGE)}&for=form`);
  expect(seen.asked).toHaveLength(1);
  await toParams(page);
  const said = page.getByText(
    `${down}，先不能开放。可以先存草稿，等网页好了再来，或者换一个判定器。`,
  );
  await expect(said).toBeVisible();
  // Asked again: down still, then not to be asked, then down still.
  const recheck = page.getByRole("button", { name: "再查一次" });
  const asked = seen.asked.length;
  await recheck.click();
  await expect.poll(() => seen.asked.length).toBe(asked + 1);
  await expect(recheck).toBeEnabled();
  await expect(said).toBeVisible();
  // Pressed with a key, it keeps the focus.
  await expect(recheck).toBeFocused();
  const still = page.getByText("刚才又查了一次，还是不行。");
  await expect(still).toBeVisible();
  const failed = page.getByText("刚才没有查成，请过一会儿再试。");
  await expect(failed).toHaveCount(0);
  seen.limited = true;
  await recheck.click();
  await expect(failed).toBeVisible();
  await expect(said).toBeVisible();
  seen.limited = false;
  await recheck.click();
  await expect(still).toBeVisible();
  await expect(failed).toHaveCount(0);
  const before = seen.asked.length;
  // Its step opened, and then the page worked here after all.
  await openFrame(page);
  await expect.poll(() => seen.asked.length).toBeGreaterThan(before);
  await inside(page).locator("#question").fill("还在吗？");
  await done(page);
  await next(page).click();
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => seen.saved.length).toBe(1);

  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await expect(said).toBeVisible();
  await openFrame(page);
  seen.problem = null;
  await page.getByRole("button", { name: "刷新" }).click();
  await expect(said).toBeHidden();
  await shownFrame(page);

  // Up again only by the time the page is opened: said no longer once it is.
  seen.problem = down;
  await page.goto("about:blank");
  await openApp(page, `/new?judge=${JUDGE}`);
  await expect(
    page.locator("#hb-judge-picked").getByText(`${down}，先不能开放。`),
  ).toBeVisible();
  seen.problem = null;
  await toParams(page);
  await expect(said).toBeHidden();
  await page.getByRole("button", { name: /^第 2 步 判定器/ }).click();
  await expect(page.locator("#hb-judge-picked")).toBeVisible();
  await expect(page.getByText(down)).toHaveCount(0);
});

test("网页打不开、参数还空着：照样能点下一步、存草稿；开放要拦，回到那张卡片；网页好了，再查一次就能填", async ({
  page,
}) => {
  const down = `这个判定器填参数的网页 ${HOST} 现在打不开`;
  const seen = await mock(page, {
    problem: down,
    params: [
      ...params,
      ...siteOnly.map((item) => ({ ...item, required: true })),
    ],
  });
  await toFill(page);
  const card = page.locator("#hb-params-page");
  const said = page.getByText(`${down}，先不能开放。`);
  await expect(said).toBeVisible();
  await expect(page.getByText("还没填好：请填写题目")).toBeVisible();
  // What the site itself asks holds it as ever.
  await next(page).click();
  await expect(page.locator("#hb-param-server")).toBeFocused();
  await page.locator("#hb-param-server").fill(ADDRESS);
  await page.locator("#hb-param-apiKey").fill(SECRET);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => seen.saved.length).toBe(1);
  const sent = seen.saved[0]?.activity.judge?.params as Record<string, unknown>;
  expect(sent).toMatchObject({ server: ADDRESS, tries: 3 });
  expect(sent.question ?? null).toBeNull();

  await page.getByRole("button", { name: "保存并开放" }).first().click();
  await expect(
    page.getByText(/还有 1 处要改。第一处：请填写题目/),
  ).toBeAttached();
  await expect(card).toBeFocused();
  expect(seen.saved).toHaveLength(1);
  const recheck = page.getByRole("button", { name: "再查一次" });
  seen.problem = null;
  await recheck.focus();
  await page.keyboard.press("Enter");
  await expect(said).toBeHidden();
  // The button went with what it was in.
  await expect(card).toBeFocused();
  await next(page).click();
  await expect(page.getByText("还没填好：请填写题目")).toHaveClass(
    /text-danger/,
  );
  await expect(page.locator("#hb-title")).toHaveCount(0);
  await openFrame(page);
  await inside(page).locator("#question").fill("现在能填了？");
  await done(page);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
});

test("网站没说附带网页开没开：不换成红包站自己的字段，写清楚，再查一次就好", async ({
  page,
}) => {
  await mock(page);
  let fails = true;
  await page.route("**/api/me/balance/hongbao", (route) =>
    fails
      ? route.fulfill({ status: 500, json: { error: {} } })
      : route.fallback(),
  );
  await toFill(page);
  const said = page.getByText(
    "没查到现在能不能打开这个网页。可以先存草稿，等网页好了再来，或者换一个判定器。",
  );
  await expect(said).toBeVisible();
  await expect(page.locator("#hb-param-question")).toHaveCount(0);
  await openButton(page).click();
  const box = page.getByRole("dialog", { name: "填参数" });
  const recheck = box.getByRole("button", { name: "再查一次" });
  await recheck.click();
  await expect(box.getByText("刚才没有查成，请过一会儿再试。")).toBeVisible();
  await expect(element(page)).toHaveCount(0);
  fails = false;
  await recheck.click();
  const frame = await shownFrame(page);
  // The button went with what it was in: Esc still closes the window.
  await expect(box.getByRole("button", { name: "刷新" })).toBeFocused();
  await setParams(frame, { question: "这下好了？" });
  await done(page);
  await expect(said).toBeHidden();
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
});

test("存或者开放没成，网页再查一次：这时挂了，回到参数那一步就看得到", async ({
  page,
}) => {
  const down = `这个判定器填参数的网页 ${HOST} 现在打不开`;
  const seen = await mock(page);
  await toFill(page);
  await setParams(await openFrame(page), { question: "还开着吗？" });
  await done(page);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  const asked = seen.asked.length;
  seen.problem = down;
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => seen.asked.length).toBe(asked + 1);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await expect(page.getByText(`${down}，先不能开放。`)).toBeVisible();
});

test("发红包时开放被拦，说是网页打不开：到了草稿的编辑页，参数那一步也写着", async ({
  page,
}) => {
  const down = `这个判定器填参数的网页 ${HOST} 现在打不开`;
  const seen = await mock(page);
  const saved = draft(seen.declarations);
  await mockDraft(page, saved);
  await page.route("**/versions/2/check", (route) =>
    route.fulfill({ json: { problems: [] } }),
  );
  await page.route("**/api/activities", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 201, json: { activity: saved } })
      : route.fallback(),
  );
  await page.route(`**/api/me/activities/${DRAFT}/open`, (route) => {
    seen.problem = down;
    return route.fulfill({
      status: 409,
      json: {
        error: { code: "JUDGE_FORM_PAGE", message: `${down}，草稿已保存。` },
      },
    });
  });
  await toFill(page);
  await setParams(await openFrame(page), { question: "还开着吗？" });
  await done(page);
  await next(page).click();
  await page.getByRole("button", { name: "保存并开放" }).first().click();
  await expect(
    page.getByText(`开放没有完成：${down}，草稿已保存。`).first(),
  ).toBeVisible();
  // 发红包's own page is on its way out till then.
  await expect(page.locator("[data-step-head='3']")).toHaveCount(1);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await expect(page.getByText(`${down}，先不能开放。`)).toBeVisible();
});

test("手机上：网页打不开、参数空着的草稿没存成，下面那条写的是为什么", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seen = await mock(page, {
    problem: `这个判定器填参数的网页 ${HOST} 现在打不开`,
  });
  await toFill(page);
  await next(page).click();
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => seen.saved.length).toBe(1);
  await expect(page.getByText("这次先不存。").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: /第 4 步 参数.*还没填好/ }),
  ).toBeVisible();
  // Held for the param now: that is what it says instead.
  await page.getByRole("button", { name: "保存并开放" }).first().click();
  await expect(
    page.getByRole("button", { name: "还有 1 处要改，跳到第一处" }),
  ).toBeVisible();
});

test("第一处写明是哪一项；结束后才公开的，问的时候和网页下面都说这个网页看得到", async ({
  page,
}) => {
  const list = (key: string, label: string): JudgeParam => ({
    key,
    label,
    type: "list",
    required: false,
  });
  await mock(page, {
    accepted: false,
    params: [
      list("hints", "提示语"),
      { ...list("answers", "答案"), revealAtEnd: true },
    ],
    html: (site) => formPage(site).replace("draw(form); });", "});"),
  });
  await toFill(page);
  const ask = page.getByRole("region", { name: "打开填参数的网页？" });
  await expect(ask).toContainText(
    "还有这个红包的标题、金额、时间和参数，包括结束后才公开的“答案”。",
  );
  const known = page.getByText("“答案”结束后才公开，但这个网页现在就看得到。");
  await expect(known).toHaveCount(0);
  await ask.getByRole("button", { name: "打开" }).click();
  const frame = await shownFrame(page);
  await expect(known).toBeVisible();
  await setParams(frame, { answers: ["", "a"] });
  await expect(page.getByText("还没填好（答案）：第 1 项是空的")).toBeVisible();
});

test("一下子改很多次：都收下，留最后写的，网站照样能点；多得不像话的才不收", async ({
  page,
}) => {
  await mock(page);
  await toFill(page);
  const frame = await openFrame(page);
  const made = await frame.evaluate(async () => {
    const { hb } = window as unknown as FormWindow;
    const asks = Array.from({ length: 150 }, (_, index) =>
      hb.setParams({ tries: index + 1, question: "滑到哪了？" }),
    );
    return (await Promise.all(asks)).at(-1);
  });
  expect(made).toEqual({ problems: [] });
  expect((await formOf(frame))?.values.tries).toBe(150);
  const codes = await frame.evaluate(async () => {
    const { hb } = window as unknown as FormWindow;
    const asks = Array.from({ length: 1000 }, () => hb.setParams({ tries: 7 }));
    const answers = await Promise.allSettled(asks);
    return answers.flatMap((answer) =>
      answer.status === "rejected" ? [answer.reason.code] : [],
    );
  });
  expect(new Set(codes)).toEqual(new Set(["busy"]));
  expect((await formOf(frame))?.values.tries).toBe(7);
  await done(page);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
});

test("站长关着附带网页时显示红包站自己的字段；没写 form 的照旧", async ({
  page,
}) => {
  const off = await mock(page, { pages: false });
  await toFill(page);
  await expect(page.locator("#hb-param-question")).toBeVisible();
  await expect(page.locator("#hb-params-page")).toHaveCount(0);
  expect(off.loads).toBe(0);
  expect(off.asked).toEqual([]);

  await page.unrouteAll();
  const none = await mock(page, { form: null });
  await toFill(page);
  await expect(page.locator("#hb-param-question")).toBeVisible();
  await expect(page.locator("#hb-params-page")).toHaveCount(0);
  expect(none.asked).toEqual([]);
});

test("网页自己往历史里加了几条，点前面的步骤照样回得去，之后也能接着走", async ({
  page,
}) => {
  await mock(page);
  await toFill(page);
  const frame = await openFrame(page);
  await setParams(frame, { question: "走到哪了？" });
  // As a page with steps of its own does, on a tap in it.
  await inside(page).locator("#question").click();
  await frame.evaluate(() => {
    for (const step of [1, 2, 3]) history.pushState({ step }, "", `#${step}`);
  });
  await done(page);
  await page.getByRole("button", { name: /^第 3 步 发多少/ }).click();
  await expect(page.locator("#hb-code-total")).toBeVisible({ timeout: 3_000 });
  await expect(element(page)).toHaveCount(0);
  await next(page).click();
  await openFrame(page);
  await done(page);
  await next(page).click();
  await expect(page.locator("#hb-title")).toBeVisible();
  await page.getByRole("button", { name: /^第 2 步 判定器/ }).click();
  await expect(page.locator("#hb-code-prompt")).toBeVisible({ timeout: 3_000 });
});

/** A draft on the 判定器, its params filled before. */
const draft = (
  declarations: JudgeDeclarations,
  more: Partial<ManagedActivity> = {},
): ManagedActivity => ({
  id: DRAFT,
  title: "今晚一题",
  rewardType: "ldc",
  participationMode: "code",
  funding: "balance",
  forceDedicated: false,
  status: "draft",
  version: 3,
  createdAt: deployedAt,
  openedAt: null,
  deadlineAt: null,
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
    featured: false,
    bySiteOwner: false,
    basedOn: null,
    listed: true,
    takenDown: false,
    newer: null,
    declarations,
    network: null,
  },
  config: {
    ...emptyActivityInput(),
    title: "今晚一题",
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
        level: "easy",
        question: "以前写的题",
        bonus: 100,
        tries: 3,
        closesAt: null,
        hints: true,
        rounds: [],
      },
    },
  },
  ...more,
});

async function mockDraft(
  page: Page,
  activity: ManagedActivity,
  answered?: () => Promise<void>,
) {
  const sent: { activity: { judge?: Record<string, unknown> } }[] = [];
  await page.route(`**/api/me/activities/${DRAFT}**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith("/claims"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    if (!pathname.endsWith(DRAFT))
      return route.fulfill({ status: 404, json: { error: {} } });
    if (route.request().method() === "GET")
      return route.fulfill({ json: { activity } });
    sent.push(route.request().postDataJSON());
    await answered?.();
    return route.fulfill({
      status: 400,
      json: { error: { code: "INVALID_REQUEST", message: "这次先不存。" } },
    });
  });
  const { title, status, author, openedAt, deadlineAt } = activity;
  await page.route(`**/api/activities/${DRAFT}**`, (route) => {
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
    if (!pathname.endsWith(DRAFT))
      return route.fulfill({ status: 404, json: { error: {} } });
    return route.fulfill({
      json: {
        activity: {
          id: DRAFT,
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
            params: params.map((param) => ({
              param,
              value: activity.config.judge?.params?.[param.key] ?? null,
            })),
          },
        } satisfies PublicActivity,
      },
    });
  });
  return sent;
}

test("编辑草稿：网页拿到存过的，改了能存；定时以后参数锁着，看红包站自己的字段，不打开网页", async ({
  page,
}) => {
  const seen = await mock(page);
  const sent = await mockDraft(page, draft(seen.declarations));
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  const frame = await openFrame(page);
  await expect(inside(page).locator("#question")).toHaveValue("以前写的题");
  expect((await formOf(frame))?.hongbao).toMatchObject({
    title: "今晚一题",
    total: 500,
    unit: "🐟",
  });
  await inside(page).locator("#question").fill("新写的题");
  await done(page);
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]?.activity.judge).toMatchObject({
    params: { question: "新写的题", bonus: 100 },
  });

  await mockDraft(
    page,
    draft(seen.declarations, {
      scheduledOpenAt: new Date(soon).toISOString(),
    }),
  );
  const loads = seen.loads;
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await expect(page.locator("#hb-param-question")).toBeDisabled();
  await expect(page.locator("#hb-param-question")).toHaveValue("以前写的题");
  await expect(page.locator("#hb-params-page")).toHaveCount(0);
  expect(seen.loads).toBe(loads);
});

/** A page longer than any window it is shown in. */
const longPage = (site: string) =>
  formPage(site).replace(
    '<div id="wrong">',
    '<div style="height:3000px"></div><div id="wrong">',
  );

test("网页在占满红包站窗口的弹窗里，只有它自己一个滚动条；关掉还在原处，再打开不重新加载", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const seen = await mock(page, { html: longPage });
  await toFill(page);
  // Nothing loads for a card alone.
  await expect(openButton(page)).toBeVisible();
  await expect(element(page)).toHaveCount(0);
  expect(seen.loads).toBe(0);

  const frame = await openFrame(page);
  const box = page.getByRole("dialog", { name: "填参数" });
  await expect(box).toContainText(HOST);
  await expect
    .poll(async () => (await element(page).boundingBox())?.width)
    .toBe(1024);
  const size = await element(page).boundingBox();
  expect(size?.height).toBeGreaterThan(700);
  // To its end and on: nothing else moves.
  const outer = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("*")]
        .filter((each) => each.scrollTop > 0)
        .map((each) => each.className),
    );
  const before = await outer();
  await inside(page).locator("#question").hover();
  for (let turn = 0; turn < 8; turn += 1) await page.mouse.wheel(0, 900);
  await expect.poll(() => frame.evaluate(() => scrollY)).toBeGreaterThan(2000);
  const down = await frame.evaluate(() => scrollY);
  expect(await outer()).toEqual(before);

  await done(page);
  await expect(openButton(page)).toBeFocused();
  // Closed, it is out of reach for the keyboard too.
  for (let turn = 0; turn < 12; turn += 1) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe(
      "IFRAME",
    );
  }
  await openFrame(page);
  expect(await frame.evaluate(() => scrollY)).toBe(down);
  expect(seen.loads).toBe(1);
  // Esc, and the 压暗层 beside it.
  await page.getByRole("button", { name: "刷新" }).focus();
  await page.keyboard.press("Escape");
  await expect(element(page)).toBeHidden();
  await openFrame(page);
  await page.mouse.click(160, 450);
  await expect(element(page)).toBeHidden();
  await expect(next(page)).toBeVisible();
  expect(seen.loads).toBe(1);
});

test("系统要求减少动态效果时，关掉的网页一样看不见、够不着", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mock(page);
  await toFill(page);
  await openFrame(page);
  await done(page);
  await expect(openButton(page)).toBeFocused();
  await openFrame(page);
  await done(page);
  await next(page).click();
  await expect(page.getByText("还没填好：请填写题目")).toHaveClass(
    /text-danger/,
  );
});

test("没点完成、直接后退：回到上一步，填过的都在", async ({ page }) => {
  await mock(page);
  await toFill(page);
  await openFrame(page);
  await inside(page).locator("#question").fill("后退以后呢？");
  await page.goBack();
  await expect(page.locator("#hb-code-total")).toBeVisible();
  await expect(element(page)).toHaveCount(0);
  // Read out as any step gone to: its title has focus.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.textContent))
    .toContain("第 3 步，共 5 步：3发多少");
  await next(page).click();
  await openFrame(page);
  await expect(inside(page).locator("#question")).toHaveValue("后退以后呢？");
});

test("改过的草稿开着网页时后退：问的那一句盖在网页上面，网页碰不到；继续编辑就回到网页", async ({
  page,
}) => {
  const seen = await mock(page);
  await mockDraft(page, draft(seen.declarations));
  // Come to as a link comes to it: back is a page of the site's.
  await openApp(page, "/help");
  await page.evaluate(
    (to) => {
      const { __TSR_index: index } = history.state as { __TSR_index: number };
      history.pushState(
        { __TSR_index: index + 1, key: "arrived", __TSR_key: "arrived" },
        "",
        to,
      );
    },
    `/🧧/${encodeActivityEmoji(DRAFT)}/📝`,
  );
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  const frame = await openFrame(page);
  await inside(page).locator("#question").fill("改了一半");
  await expect
    .poll(async () => (await formOf(frame))?.values.question)
    .toBe("改了一半");
  await page.goBack();
  const ask = page.getByRole("dialog", { name: "还有没保存的修改" });
  await expect(ask).toBeVisible();
  // The dialog of the page is there under it, dimmed and out of reach.
  const under = element(page).locator("xpath=ancestor::*[@role='dialog']");
  await expect(under).toHaveAttribute("inert");
  const box = await element(page).boundingBox();
  if (!box) throw new Error("FRAME_NOT_DRAWN");
  expect(
    await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.classList.contains("scrim"),
      [box.x + 20, box.y + 20] as const,
    ),
  ).toBe(true);
  await ask.getByRole("button", { name: "继续编辑" }).click();
  await expect(ask).toHaveCount(0);
  await expect(under).not.toHaveAttribute("inert");
  await expect(inside(page).locator("#question")).toHaveValue("改了一半");
  await page.goBack();
  await ask.getByRole("button", { name: "放弃修改并离开" }).click();
  await expect(
    page.getByRole("heading", { name: "帮助", level: 1 }),
  ).toBeVisible();
  await expect(element(page)).toHaveCount(0);
});

test("关着的时候窗口变窄、变宽，再打开还是占满，不缩小也不错位", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mock(page);
  await toFill(page);
  const frameBox = () => element(page).boundingBox();
  await openFrame(page);
  await expect.poll(async () => (await frameBox())?.width).toBe(1024);
  const wide = await frameBox();
  await done(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await openFrame(page);
  // Edge to edge, and down to the screen's.
  await expect
    .poll(async () => {
      const box = await frameBox();
      return box && [box.x, box.width, Math.round(box.y + box.height)];
    })
    .toEqual([0, 390, 800]);
  await done(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFrame(page);
  await expect.poll(frameBox).toEqual(wide);
});

test("打开过网页再关掉，网站更新了照样会说；开着的时候不说", async ({
  page,
}) => {
  await mock(page);
  await mockDraft(page, draft(declared({ page: PAGE, plain: true })));
  await page.route("**/version.json", (route) =>
    route.fulfill({ json: { build: 9_999_999_999 } }),
  );
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await openFrame(page);
  const said = page.getByRole("dialog", { name: "网站更新了" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(2_500);
  await expect(said).toHaveCount(0);
  await done(page);
  await expect(said).toBeVisible({ timeout: 6_000 });
});

test("开发包 AGENTS.md 里那个完整的网页：接着草稿排过的写，回车不会重排，每个字都交上来", async ({
  page,
}) => {
  const agents = readFileSync("kit/AGENTS.md", "utf8");
  const [, html = ""] =
    /```html\n(<!doctype html>\n(?:(?!```)[\s\S])*hb\.setParams\((?:(?!```)[\s\S])*)```/.exec(
      agents,
    ) ?? [];
  const seen = await mock(page, {
    params: [
      {
        key: "rounds",
        label: "回合",
        type: "table",
        minRows: 2,
        maxRows: 10,
        columns: [
          { key: "at", label: "揭晓时间", type: "time" },
          { key: "question", label: "题目", type: "text" },
        ],
      },
    ],
    html: (site) => html.replace("https://hb.lafi.sh/sdk", `${site}/sdk`),
  });
  const rounds = Array.from({ length: 6 }, (_, index) => ({
    at: soon + index * 7 * HOUR,
    question: `第 ${index + 1} 题`,
  }));
  const saved = draft(seen.declarations);
  const { judge: filled } = saved.config;
  if (!filled) throw new Error("NO_JUDGE");
  const sent = await mockDraft(page, {
    ...saved,
    config: { ...saved.config, judge: { ...filled, params: { rounds } } },
  });
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await openButton(page).click();
  await expect(inside(page).getByText("每回合问什么？")).toBeVisible();
  await expect(inside(page).getByLabel("几回合")).toHaveValue("6");
  await expect(inside(page).getByLabel("每隔几小时揭晓一次")).toHaveValue("7");
  const box = inside(page).getByPlaceholder("题目").nth(1);
  await box.fill("第二题改过");
  await box.press("Enter");
  await box.pressSequentially("了");
  await done(page);
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]?.activity.judge?.params).toEqual({
    rounds: rounds.map((round, index) =>
      index === 1 ? { ...round, question: "第二题改过了" } : round,
    ),
  });
  // And its button does set them anew.
  await openButton(page).click();
  await inside(page).getByLabel("几回合").fill("3");
  await inside(page).getByRole("button", { name: "排好时间" }).click();
  await expect(inside(page).getByPlaceholder("题目")).toHaveCount(3);
});

test("保存的时候网页碰不到；这时它才交来的不丢，存完就进表单", async ({
  page,
}) => {
  const seen = await mock(page);
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const sent = await mockDraft(page, draft(seen.declarations), () => answered);
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  const frame = await openFrame(page);
  await done(page);
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => sent.length).toBe(1);
  await expect(element(page)).toHaveAttribute("inert");
  let taken = false;
  const late = setParams(frame, { question: "存到一半想起来的" }).then(
    (said) => {
      taken = true;
      return said;
    },
  );
  await page.waitForTimeout(200);
  expect(taken).toBe(false);
  answer();
  expect(await late).toEqual({ problems: [] });
  await expect(element(page)).not.toHaveAttribute("inert");
  await page.getByRole("button", { name: "存草稿" }).first().click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]?.activity.judge?.params).toMatchObject({
    question: "存到一半想起来的",
  });
});

test("判定器被站长撤下以后，用过它的草稿不再打开它的网页，也不查", async ({
  page,
}) => {
  const seen = await mock(page);
  const old = draft(seen.declarations);
  await mockDraft(page, {
    ...old,
    ...(old.judgeSource && {
      judgeSource: { ...old.judgeSource, takenDown: true },
    }),
  });
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await expect(page.locator("#hb-param-question")).toHaveValue("以前写的题");
  await expect(page.locator("#hb-params-page")).toHaveCount(0);
  expect([seen.loads, seen.asked.length]).toEqual([0, 0]);
});

test("开放前检查参数时，网页又交来一样的：照常开放；交来别的：不开放，说一声", async ({
  page,
}) => {
  const seen = await mock(page);
  const sent = await mockDraft(page, draft(seen.declarations));
  let asked = 0;
  let answer = () => {};
  // What was filled is still being asked about as the press comes.
  let filling = false;
  await page.route("**/versions/2/fill", async (route) => {
    if (filling) await new Promise((done) => setTimeout(done, 20_000));
    await route.fallback().catch(() => {});
  });
  await page.route("**/versions/2/check", async (route) => {
    asked += 1;
    await new Promise<void>((done) => {
      answer = done;
    });
    await route.fulfill({ json: { problems: [] } });
  });
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  const frame = await openFrame(page);
  await done(page);
  filling = true;
  await setParams(frame, { question: "先写的" });
  const open = page.getByRole("button", { name: "保存并开放" }).first();
  await open.click();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await setParams(frame, { question: "检查时改的" });
  answer();
  await expect(
    page.getByText("刚刚有改动，这次没有开放，请再点一次。").first(),
  ).toBeAttached();
  expect(sent).toHaveLength(0);

  const before = asked;
  await open.click();
  await expect.poll(() => asked).toBeGreaterThan(before);
  await setParams(frame, { question: "检查时改的" });
  answer();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]?.activity.judge).toMatchObject({
    params: { question: "检查时改的" },
  });
});

const STARS = "99999999-8888-4999-8aaa-bbbbbbbbbbbd";

/** One 三方积分, 星星, whole ones only; listed while `online`. */
async function mockStars(page: Page) {
  const state = { online: true, reads: 0 };
  await page.route("**/api/points", (route) => {
    state.reads += 1;
    return route.fulfill({
      json: {
        enabled: true,
        items: [
          {
            id: STARS,
            name: "星星",
            unit: "星星",
            step: 100,
            issuerName: "星星乐园",
            host: "stars.example.com",
            status: "online",
            intro: "",
            keyGuide: "",
            noRecipient: "",
            arrival: "",
            notAllowed: "",
            insufficient: "",
            keyInvalid: "",
          },
        ].filter(() => state.online),
      },
    });
  });
  return state;
}

test("填好金额参数再换成三方积分：框里的数不变，按新的单位算", async ({
  page,
}) => {
  await mock(page, {
    form: null,
    params: params.filter(({ key }) => ["bonus", "question"].includes(key)),
  });
  await mockStars(page);
  await openApp(page, `/new?judge=${JUDGE}`);
  await expect(page.getByText("@maker · 第 2 版")).toBeVisible();
  await next(page).click();
  await page.locator("#hb-code-total").fill("20");
  await next(page).click();
  const bonus = page.locator("#hb-param-bonus");
  await bonus.fill("5");
  await page.locator("#hb-param-question").fill("题目");
  await page.getByRole("button", { name: /^第 3 步 发多少/ }).click();
  await page
    .getByRole("button", { name: /三方积分/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: /星星/ })
    .or(dialog.getByRole("radio", { name: /星星/ }))
    .first()
    .click();
  await expect(page.locator("#hb-code-total")).toHaveValue("20");
  await next(page).click();
  await expect(bonus).toHaveValue("5");
});

test("编辑三方积分的草稿时这种积分暂停了：存下的金额参数不变", async ({
  page,
}) => {
  await page.clock.install();
  const seen = await mock(page, {
    form: null,
    params: params.filter(({ key }) => ["bonus", "question"].includes(key)),
  });
  const stars = await mockStars(page);
  const saved = draft(seen.declarations);
  const { judge } = saved.config;
  if (!judge) throw new Error("NO_JUDGE");
  const sent = await mockDraft(page, {
    ...saved,
    funding: "points",
    config: {
      ...saved.config,
      funding: "points",
      pointsSystemId: STARS,
      money: { mode: "code", totalAmount: "20", count: 5, minEach: "1" },
      judge: { ...judge, params: { bonus: 5, question: "以前写的题" } },
    },
  });
  const save = async () => {
    const before = sent.length;
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => sent.length).toBe(before + 1);
    return sent.at(-1)?.activity.judge?.params;
  };
  await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
  const amount = page.getByRole("button", { name: /^第 3 步 发多少/ });
  await amount.click();
  await expect(
    page.getByRole("button", { name: /三方积分|更换/ }).first(),
  ).toContainText("星星");
  await page.locator("#hb-code-total").fill("30");
  expect(await save()).toMatchObject({ bonus: 5 });
  // Read again a while on, it is not in the list any more.
  stars.online = false;
  const { reads } = stars;
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await expect(page.locator("#hb-code-total")).toHaveCount(0);
  await page.clock.fastForward(61_000);
  await amount.click();
  await expect.poll(() => stars.reads).toBeGreaterThan(reads);
  await expect(amount).toHaveAccessibleName(/30\.00 LDC/);
  await page.getByRole("button", { name: /^第 4 步 参数/ }).click();
  await page.locator("#hb-param-question").fill("改过的题");
  expect(await save()).toEqual({ bonus: 5, question: "改过的题" });
});

test("再发一个同样的：原来的红包只读一次，表单开着不再读", async ({ page }) => {
  const seen = await mock(page, { form: null });
  await mockDraft(
    page,
    draft(seen.declarations, {
      status: "active",
      openedAt: deployedAt,
      deadlineAt: new Date(Date.now() + 86_400_000).toISOString(),
    } as Partial<ManagedActivity>),
  );
  const reads: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes(DRAFT)) reads.push(url.pathname);
  });
  await openApp(page, `/new?from=${DRAFT}`);
  await expect(next(page)).toBeVisible();
  await page.waitForTimeout(1_000);
  const before = reads.length;
  await page.waitForTimeout(15_000);
  expect(reads.slice(before)).toEqual([]);
});

test.describe("手指点", () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } =
    devices["Pixel 7"];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });

  const press = (page: Page, name: string) =>
    page.getByRole("button", { name, exact: true }).tap();
  /** Typed in the page and left there: no change of it was handed over yet. */
  const type = async (page: Page, text: string) => {
    if (!(await element(page).isVisible())) await openButton(page).tap();
    await shownFrame(page);
    const box = inside(page).locator("#question");
    await box.tap();
    await box.fill("");
    await box.pressSequentially(text);
  };

  test("在网页里刚打完字就点存草稿、保存并开放，存的是新写的", async ({
    page,
  }) => {
    const seen = await mock(page, { html: onLeaving });
    const sent = await mockDraft(page, draft(seen.declarations));
    await openApp(page, `/🧧/${encodeActivityEmoji(DRAFT)}/📝`);
    await page.getByRole("button", { name: /^第 4 步 参数/ }).tap();
    for (const [index, name] of ["存草稿", "保存并开放"].entries()) {
      await type(page, `第 ${index + 1} 次写的`);
      await press(page, "完成");
      await page.getByRole("button", { name }).first().tap();
      await expect.poll(() => sent.length).toBe(index + 1);
      expect(sent[index]?.activity.judge).toMatchObject({
        params: { question: `第 ${index + 1} 次写的` },
      });
    }
  });

  test("刚打完字就换步骤、刷新、点下一步，都不丢", async ({ page }) => {
    const seen = await mock(page, { html: onLeaving });
    await toFill(page);
    await type(page, "刷新以后呢？");
    await press(page, "刷新");
    await expect.poll(() => seen.loads).toBe(2);
    await shownFrame(page);
    await expect(inside(page).locator("#question")).toHaveValue("刷新以后呢？");
    await type(page, "回头看一眼？");
    await press(page, "完成");
    await page.getByRole("button", { name: /^第 3 步 发多少/ }).tap();
    await expect(page.locator("#hb-code-total")).toBeVisible();
    await next(page).tap();
    await openButton(page).tap();
    await shownFrame(page);
    await expect(inside(page).locator("#question")).toHaveValue("回头看一眼？");
    // Not filled as the site knew it, till that press.
    await inside(page).locator("#question").fill("");
    await inside(page).locator("#bonus").tap();
    await expect(page.getByText("还没填好：请填写题目")).toBeAttached();
    await type(page, "这次走得掉？");
    await press(page, "完成");
    await next(page).tap();
    await expect(page.locator("#hb-title")).toBeVisible();
  });

  test("网页自己往历史里加了几条，点完成照样关得掉，马上点下一步也走得动", async ({
    page,
  }) => {
    await mock(page);
    await toFill(page);
    await type(page, "走到哪了？");
    const frame = await shownFrame(page);
    await frame.evaluate(() => {
      for (const step of [1, 2, 3]) history.pushState({ step }, "", `#${step}`);
    });
    await press(page, "完成");
    await next(page).tap();
    await expect(page.locator("#hb-title")).toBeVisible();
    await expect(element(page)).toHaveCount(0);
    await page.getByRole("button", { name: /^第 4 步 参数/ }).tap();
    await openButton(page).tap();
    await shownFrame(page);
    await expect(inside(page).locator("#question")).toHaveValue("走到哪了？");
  });

  test("网页从底部拉起来，上沿停在顶栏的一半，左右和下面都占满；返回只关掉它", async ({
    page,
  }) => {
    const seen = await mock(page, { html: longPage });
    await toFill(page);
    await openButton(page).tap();
    const frame = await shownFrame(page);
    const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
    const box = page.getByRole("dialog", { name: "填参数" });
    await expect.poll(async () => (await box.boundingBox())?.y).toBe(32);
    const size = await element(page).boundingBox();
    expect(size).toMatchObject({ x: 0, width });
    expect((size?.y ?? 0) + (size?.height ?? 0)).toBeCloseTo(height, 0);
    expect(size?.height).toBeGreaterThan(height - 100);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);

    await setParams(frame, { question: "返回以后呢？" });
    await page.goBack();
    await expect(element(page)).toBeHidden();
    await expect(next(page)).toBeVisible();
    await openButton(page).tap();
    await shownFrame(page);
    // With entries of its own over the window's, 完成 still closes it.
    await inside(page).locator("#question").tap();
    await frame.evaluate(() => {
      for (const step of [1, 2]) history.pushState({ step }, "", `#${step}`);
    });
    await press(page, "完成");
    await expect(element(page)).toBeHidden();
    expect(seen.loads).toBe(1);
    await next(page).tap();
    await expect(page.locator("#hb-title")).toBeVisible();
  });
});
