import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  type DiscoveryCard,
  JUDGE_PROTOCOL,
  type JudgeBackend,
  type JudgeCheck,
  type JudgeHooks,
  type JudgePage,
  type MyJudgeDetail,
  type MyJudgeVersion,
  type OwnJudgeUse,
  type SquareJudge,
} from "../packages/contracts/src";
import {
  type MockUser,
  mockSession,
  openApp,
  shot,
  toParams,
  viewer,
} from "./support/app";

// 判定器广场 (docs/judge-square-design.md §8, §15) on the web, against a
// mocked API: 站长精选 and 大家做的, another's 判定器页, 复制一份来改 and
// 写一个判定器, and the 判定器广场 section of one's own page.

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const deployedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();

const guessCode = [
  "export const params = [",
  '  { key: "max", label: "最大", hint: "猜的范围", type: "integer", min: 2, max: 1000, default: 100 },',
  '  { key: "answer", label: "答案", type: "integer", revealAtEnd: true },',
  "];",
  "export function judge(submission) {",
  "  return Number(submission.input) === submission.params.answer",
  '    ? { ok: true, amount: submission.share.min, message: "猜中了" }',
  '    : { ok: false, message: "不对" };',
  "}",
].join("\n");

const GUESS = "33333333-4444-4555-8666-777777777777";
const NETWORKED = "44444444-5555-4666-8777-888888888888";
const MINE = "55555555-6666-4777-8888-999999999999";
const COPIED = "66666666-7777-4888-8999-aaaaaaaaaaaa";

const maker = { username: "maker", displayName: "做题家", avatarUrl: null };

const guess: SquareJudge = {
  id: GUESS,
  name: "猜数字",
  description: "猜 1–100 之间的数，猜中的领",
  author: maker,
  basedOn: null,
  featured: true,
  bySiteOwner: false,
  network: false,
  stats: { hongbao: 3, judged: 1200, claimed: 15 },
};
const networked: SquareJudge = {
  ...guess,
  id: NETWORKED,
  name: "联网问答",
  description: "问对方的服务器",
  featured: false,
  network: true,
  stats: { hongbao: 1, judged: 4, claimed: 1 },
};

const guessPage: JudgePage = {
  ...guess,
  own: false,
  listed: true,
  codePublic: "always",
  version: {
    n: 2,
    fingerprint: sha256(guessCode),
    deployedAt,
    declarations: {
      meta: null,
      params: [
        {
          key: "max",
          label: "最大",
          hint: "猜的范围",
          type: "integer",
          min: 2,
          max: 1000,
          default: 100,
        },
        { key: "answer", label: "答案", type: "integer", revealAtEnd: true },
      ],
      hongbao: {
        count: { min: 1, max: 10, default: 5 },
        total: { default: 500 },
        minEach: { min: 10 },
        deadline: { value: 3, unit: "days" },
        humanCheck: true,
      },
      check: false,
    },
    network: null,
    code: guessCode,
  },
  versions: [{ n: 2, deployedAt, opened: 3 }],
};

/** A 红包 on a 判定器, as 红包广场 lists it. */
const usedCard = {
  id: "cccccccc-0000-4000-8000-000000000000",
  title: "猜数字红包",
  rewardType: "ldc",
  participationMode: "code",
  status: "active",
  author: { id: "maker-id", ...maker },
  forceDedicated: false,
  topicUrl: null,
  openedAt: deployedAt,
  deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
  quantity: { mode: "exact", total: 5, claimed: 2, remaining: 3 },
  reward: {
    mode: "fixed",
    totalAmount: "0.50",
    unitAmount: "0.10",
    count: 5,
  },
  myClaim: null,
} satisfies DiscoveryCard;

/** One's own, out of the 广场 at first. */
function mineDetail(): MyJudgeDetail {
  return {
    id: MINE,
    name: "我的猜谜",
    description: "",
    codePublic: "ended",
    createdAt: deployedAt,
    updatedAt: deployedAt,
    latest: { n: 1, deployedAt, passed: true },
    usable: { n: 1, declarations: null, network: null },
    opened: 0,
    listed: false,
    featurable: true,
    takenDown: null,
    featured: null,
    outdated: false,
    notice: null,
    stats: { hongbao: 0, judged: 0, claimed: 0 },
    publicN: null,
    updating: null,
    withdrawable: null,
    versions: [
      {
        n: 1,
        fingerprint: sha256("mine"),
        deployedAt,
        checkedAt: deployedAt,
        protocol: JUDGE_PROTOCOL,
        testsDigest: sha256("tests"),
        passed: true,
        network: null,
        declarations: null,
        opened: 0,
        withdrawnAt: null,
      },
    ],
  };
}

/** One of mine as a deploy left it: 第 n 版, its tests passed. */
function mineVersion(n: number, opened: number): MyJudgeVersion {
  return {
    n,
    fingerprint: sha256(`mine ${n}`),
    deployedAt,
    checkedAt: deployedAt,
    protocol: JUDGE_PROTOCOL,
    testsDigest: sha256("tests"),
    passed: true,
    network: null,
    declarations: null,
    opened,
    withdrawnAt: null,
  };
}

/** What the server tells its author others have of it (§17). */
function usesOf(mine: MyJudgeDetail): OwnJudgeUse | undefined {
  if (!mine.listed || mine.takenDown) return undefined;
  const { publicN, usable } = mine;
  const kept = mine.versions.find((version) => version.n === publicN);
  return {
    mine: usable && !usable.old ? usable.n : null,
    ...(usable?.old ? { old: true as const } : {}),
    others: kept && kept.protocol < JUDGE_PROTOCOL ? null : publicN,
    ...(publicN === null ? { unseen: true as const } : {}),
    ...(mine.pinned ? { pinned: true as const } : {}),
  };
}

type Asked = Awaited<ReturnType<typeof mockSquare>>["asked"];

/** The 广场's reads and one's own 判定器, as the server would answer them. */
async function mockSquare(page: Page, user: MockUser | null) {
  const asked = {
    lists: [] as string[],
    listings: [] as { listed: boolean; featurable: boolean }[],
    notices: [] as { notice: string; outdated: boolean }[],
    backends: [] as string[],
    deploys: [] as Record<string, unknown>[],
    saved: [] as { activity: { judge?: Record<string, unknown> } }[],
  };
  let mine = mineDetail();
  const state = {
    get mine(): MyJudgeDetail {
      return { ...mine, uses: usesOf(mine) };
    },
    set mine(next) {
      mine = next;
    },
    backends: [] as JudgeBackend[],
    /** 联网问答 takes a backend's 事件 instead of asking an address. */
    hooks: null as JudgeHooks | null,
  };
  await mockSession(page, user);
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
    const url = new URL(route.request().url());
    const rest = url.pathname.slice("/api/judges".length);
    if (rest === "") {
      asked.lists.push(url.search);
      const tab = url.searchParams.get("tab");
      return route.fulfill({
        json: {
          items: tab === "all" ? [networked, guess] : [guess],
          nextCursor: null,
        },
      });
    }
    if (rest === `/${GUESS}`)
      return route.fulfill({ json: { judge: guessPage } });
    if (rest === `/${NETWORKED}`)
      return route.fulfill({
        json: {
          judge: {
            ...guessPage,
            ...networked,
            version: {
              n: 1,
              fingerprint: sha256("networked"),
              deployedAt,
              declarations: state.hooks
                ? {
                    meta: null,
                    params: [],
                    hongbao: null,
                    check: false,
                    hooks: state.hooks,
                  }
                : null,
              network: state.hooks ? null : ["https://api.example.com/hb/"],
              code: "export const network = ['https://api.example.com/hb/'];",
            },
          } satisfies JudgePage,
        },
      });
    if (rest === `/${GUESS}/versions/2`)
      return route.fulfill({
        json: { code: guessCode, fingerprint: sha256(guessCode) },
      });
    if (rest.endsWith("/activities"))
      return route.fulfill({ json: { items: [], nextCursor: null } });
    // One's own, as the API answers its author (§17.3): in the 广场 or not
    // as its state says, on the version they open a 红包 with.
    if (rest === `/${MINE}`)
      return route.fulfill({
        json: {
          judge: {
            ...guessPage,
            id: MINE,
            name: mine.name,
            description: mine.description,
            own: true,
            listed: mine.listed && !mine.takenDown,
            ...(mine.usable
              ? {
                  version: guessPage.version && {
                    ...guessPage.version,
                    n: mine.usable.n,
                  },
                  ...(mine.publicN === null ? { onlyMine: true as const } : {}),
                }
              : { version: null, versions: [] }),
            uses: state.mine.uses,
            ...(mine.takenDown ? { takenDown: mine.takenDown } : {}),
          } satisfies JudgePage,
        },
      });
    if (rest === `/${COPIED}`)
      return route.fulfill({
        json: { judge: { ...guessPage, id: COPIED, own: true } },
      });
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  await page.route("**/api/me/judges**", (route) => {
    const url = new URL(route.request().url());
    const rest = url.pathname.slice("/api/me/judges".length);
    if (rest === "") return route.fulfill({ json: { items: [state.mine] } });
    if (rest === `/${MINE}/listing`) {
      const body = route.request().postDataJSON();
      asked.listings.push(body);
      mine = {
        ...mine,
        listed: body.listed,
        featurable: body.featurable,
        codePublic: body.listed ? "always" : mine.codePublic,
      };
      return route.fulfill({ json: { judge: state.mine } });
    }
    if (rest === `/${MINE}/notice`) {
      const body = route.request().postDataJSON();
      asked.notices.push(body);
      mine = {
        ...mine,
        outdated: body.outdated,
        notice: body.notice
          ? {
              text: body.notice,
              at:
                mine.notice && mine.notice.text === body.notice
                  ? mine.notice.at
                  : new Date().toISOString(),
            }
          : null,
      };
      return route.fulfill({ json: { judge: state.mine } });
    }
    if (rest.startsWith(`/${MINE}/backends`)) {
      if (route.request().method() === "POST") {
        const move = rest.split("/").at(-1);
        const { origin } = route.request().postDataJSON();
        asked.backends.push(`${move} ${origin}`);
        state.backends = state.backends.map((site) =>
          site.origin === origin
            ? {
                ...site,
                stopped:
                  move === "stop"
                    ? {
                        by: "author",
                        at: new Date().toISOString(),
                        reason: null,
                      }
                    : null,
              }
            : site,
        );
      }
      return route.fulfill({ json: { items: state.backends } });
    }
    if (rest === `/${MINE}`)
      return route.fulfill({ json: { judge: state.mine } });
    if (rest === `/${COPIED}`)
      return route.fulfill({
        json: { judge: { ...mineDetail(), id: COPIED, name: "猜数字" } },
      });
    if (rest.includes("/versions/"))
      return route.fulfill({
        json: {
          code: "export function judge() { return { ok: false }; }",
          tests: '{ "tests": [] }',
          versions: { next: 2, versions: [] },
          declarations: null,
        },
      });
    return route.fulfill({ status: 404, json: { error: {} } });
  });
  await page.route("**/api/me/merchants", (route) =>
    route.fulfill({
      json: {
        items: [],
        nextCursor: null,
        currentMerchantId: null,
        canCreate: true,
        canSimulate: false,
      },
    }),
  );
  // A draft saved: what was sent is all a test looks at.
  await page.route("**/api/activities", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    asked.saved.push(route.request().postDataJSON());
    return route.abort();
  });
  await page.route("**/api/judge/check", (route) => {
    const body = route.request().postDataJSON();
    asked.deploys.push(body);
    return route.fulfill({
      json: {
        check: {
          fingerprint: sha256(body.code),
          testsDigest: sha256(body.tests),
          protocol: JUDGE_PROTOCOL,
          passed: true,
          network: null,
          problems: [],
          tests: [{ name: "答对", passed: true, ms: 3 }],
          unstable: [],
          slowestMs: 3,
          checkedAt: new Date().toISOString(),
          kind: "deploy",
          deploysLeft: 6,
          declarations: { meta: null, params: [], hongbao: null, check: false },
          judge: {
            id: COPIED,
            name: body.judge.name,
            description: body.judge.description ?? "",
            version: 1,
            versions: {
              next: 2,
              versions: [
                {
                  n: 1,
                  fingerprint: sha256(body.code),
                  at: new Date().toISOString(),
                  testsDigest: sha256(body.tests),
                  passed: true,
                  protocol: JUDGE_PROTOCOL,
                },
              ],
            },
          },
        } satisfies JudgeCheck,
      },
    });
  });
  return { asked, state };
}

const member: MockUser = { ...viewer, balance: true, balancePlus: true };

/** 部署并跑测试 puts in 第 2 版, its tests passed. */
async function deploysSecond(
  page: Page,
  state: Awaited<ReturnType<typeof mockSquare>>["state"],
) {
  await page.route("**/api/judge/check", (route) => {
    const body = route.request().postDataJSON();
    const deployed = {
      n: 2,
      fingerprint: sha256(body.code),
      at: new Date().toISOString(),
      testsDigest: sha256(body.tests),
      passed: true,
      protocol: JUDGE_PROTOCOL,
    };
    state.mine = {
      ...state.mine,
      withdrawable: 2,
      latest: { n: 2, deployedAt, passed: true },
      usable: { n: 2, declarations: null, network: null },
      versions: [mineVersion(2, 0), ...state.mine.versions],
    };
    return route.fulfill({
      json: {
        check: {
          fingerprint: deployed.fingerprint,
          testsDigest: deployed.testsDigest,
          protocol: JUDGE_PROTOCOL,
          passed: true,
          network: null,
          problems: [],
          tests: [{ name: "答对", passed: true, ms: 3 }],
          unstable: [],
          slowestMs: 3,
          checkedAt: deployed.at,
          kind: "deploy",
          deploysLeft: 6,
          declarations: {
            meta: null,
            params: [],
            hongbao: null,
            check: false,
          },
          judge: {
            id: MINE,
            name: "我的猜谜",
            description: "",
            version: 2,
            versions: { next: 3, versions: [deployed] },
          },
        } satisfies JudgeCheck,
      },
    });
  });
}

/** 第 2 版 written and deployed on one's own 判定器's page. */
async function deploySecond(page: Page) {
  const code = page.getByRole("textbox", { name: /^judge\.js/ });
  await code.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("\n// 第 2 版");
  await page.getByRole("button", { name: "部署并跑测试" }).click();
}

test.describe("判定器广场", () => {
  test("游客：一进来是大家做的，能按用得最多排；站长精选另一个页签；卡上写作者、数据和标签；没有我的", async ({
    page,
  }) => {
    const { asked } = await mockSquare(page, null);
    await openApp(page, "/judges");
    await expect(
      page.getByRole("heading", { name: "判定器广场", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("挑一个判定器，填几项参数就能发红包。"),
    ).toBeVisible();
    // 大家做的 first (2026-10-30).
    await expect(
      page.getByRole("button", { name: "大家做的" }),
    ).toHaveAttribute("aria-pressed", "true");
    const online = page.getByRole("article").filter({ hasText: "联网问答" });
    await expect(
      online.getByRole("button", { name: "联网" }),
    ).toHaveAccessibleDescription(
      "会把领的人提交的内容发到别的网站，或者按别的网站推送过来的结果判定，由对方决定发不发、发多少。",
    );
    await page.getByRole("button", { name: "用得最多" }).click();
    await expect.poll(() => asked.lists.at(-1)).toContain("sort=used");
    await expect(page.getByRole("button", { name: "我的" })).toHaveCount(0);
    await page.getByRole("button", { name: "站长精选" }).click();
    await expect(page).toHaveURL(/[?&]tab=featured(&|$)/);
    const card = page.getByRole("article").filter({ hasText: "猜数字" });
    await expect(card).toContainText("@maker");
    await expect(card).toContainText("猜 1–100 之间的数，猜中的领");
    await expect(card).toContainText(
      "发过 3 个红包 · 判定 1,200 次 · 领到 15 人次",
    );
    await expect(
      card.getByRole("button", { name: "精选" }),
    ).toHaveAccessibleDescription("站长挑选或改进过的判定器。");
  });

  test("别人的判定器页：参数、发红包时的默认值、代码、版本；用它发红包 ▾ 复制用它发红包的链接；复制一份来改带着代码和名字，测试自己写，有帮助入口，能选加入广场（§16.1），部署后到它的判定器页", async ({
    page,
    context,
  }) => {
    const { asked } = await mockSquare(page, member);
    await openApp(page, "/judges");
    await page
      .getByRole("article")
      .filter({ hasText: "猜数字" })
      .getByRole("link", { name: "查看" })
      .click();
    await expect(page).toHaveURL(new RegExp(`/judges/${GUESS}$`));
    await expect(
      page.getByRole("heading", { name: "猜数字", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("最大（整数，2–1000，默认 100）"),
    ).toBeVisible();
    await expect(page.getByText("猜的范围", { exact: true })).toBeVisible();
    await expect(page.getByText("答案（整数，结束后公开）")).toBeVisible();
    // Not all of it is 发多少 (the user, 2026-11-22).
    await expect(
      page.getByRole("heading", { name: "发红包时的默认值" }),
    ).toBeVisible();
    for (const line of [
      "总奖池默认 5 LDC",
      "默认开放 3 天后截止",
      "建议打开领取前人机验证",
    ])
      await expect(page.getByText(line, { exact: true })).toBeVisible();
    // 用它发红包 ▾ (judge-square §6): the menu opens under the button, as
    // menus do, and says what it copies: the way in, not this page (the
    // user, 2026-11-22).
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    // Its own header's: the 广场's cards may still be leaving behind it.
    const head = page.locator("header", {
      has: page.getByRole("heading", { name: "猜数字", level: 1 }),
    });
    const send = head.getByRole("link", { name: "用它发红包", exact: true });
    await head.getByRole("button", { name: "用它发红包的更多做法" }).click();
    const copy = page.getByRole("menuitem", { name: "复制用它发红包的链接" });
    await expect(copy).toBeVisible();
    const face = await send.boundingBox();
    const menu = await page.getByRole("menu").boundingBox();
    if (!face || !menu) throw new Error("NO_BOX");
    expect(menu.y).toBeGreaterThanOrEqual(face.y + face.height);
    await copy.click();
    await expect(
      head.getByRole("link", { name: "已复制", exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
      new RegExp(`/new\\?judge=${GUESS}$`),
    );
    await expect(
      page.getByText(`第 2 版 · 代码指纹 ${sha256(guessCode).slice(0, 8)}…`),
    ).toBeVisible();
    const version = page.getByRole("button", { name: /^第 2 版 ·/ });
    await expect(version).toContainText("部署");
    await expect(version).toContainText("开放过 3 个红包");
    // 点开看代码 (§8): a version opens in its own dialog (2026-11-11).
    await version.click();
    const opened = page.getByRole("dialog", { name: "第 2 版" });
    await expect(opened.getByText(sha256(guessCode))).toBeVisible();
    await expect(
      opened.getByRole("textbox", { name: "第 2 版" }),
    ).toContainText("export const params");
    await opened.getByRole("button", { name: "关闭" }).click();
    await expect(opened).toBeHidden();
    await expect(version).toBeFocused();
    await expect(page.getByRole("heading", { name: "用它的红包" })).toHaveCount(
      0,
    );
    await page.getByRole("link", { name: "复制一份来改" }).click();
    await expect(page).toHaveURL(new RegExp(`/judges/new\\?from=${GUESS}$`));
    await expect(
      page.getByRole("heading", { name: "写一个判定器", level: 1 }),
    ).toBeVisible();
    await expect(page.locator("#hb-judge-name")).toHaveValue("猜数字");
    await expect(
      page.getByText("基于 @maker 的判定器，署名会一直留着。"),
    ).toBeVisible();
    // Where writing one is told, in new tabs (§16.1).
    for (const [name, href] of [
      ["做一个玩法 ↗", "/help/start"],
      ["开发文档 ↗", "/help/code"],
      ["给 AI 的说明 ↗", "/help/code#ai"],
    ] as const) {
      const link = page.getByRole("link", { name, exact: true });
      await expect(link).toHaveAttribute("href", href);
      await expect(link).toHaveAttribute("target", "_blank");
    }
    // 设置, made with its first deploy: the 广场 asked as on its page.
    const join = page.getByRole("switch", { name: "加入判定器广场" });
    await join.click();
    const asking = page.getByRole("dialog", { name: "加入判定器广场？" });
    await expect(asking).toContainText(
      "代码会一直公开，改不回来；别人能看代码、用它发红包。",
    );
    await asking.getByRole("switch", { name: "允许站长选入精选" }).click();
    await asking.getByRole("button", { name: "加入" }).click();
    await expect(asking).toBeHidden();
    await expect(join).toHaveAttribute("aria-checked", "true");
    // In the 广场 is public for good: 一直公开, not to be changed here
    // (option cards since 2026-11-11: the other one can't be picked).
    const shownPublic = page.getByRole("group", { name: "代码公开" });
    await expect(
      shownPublic.getByRole("button", { name: /^一直公开/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      shownPublic.getByRole("button", { name: /^结束后公开/ }),
    ).toBeDisabled();
    await expect(
      page.getByText("第一次部署时一起保存，以后在判定器页点“编辑”改。"),
    ).toBeVisible();
    await expect(
      page.getByText(
        "部署时会用这些测试检查代码，只有你自己看得到。原作者的测试不会复制过来，要自己写。",
      ),
    ).toBeVisible();
    const tests = page.getByRole("textbox", { name: /^tests\.json/ });
    await tests.click();
    await page.keyboard.insertText(
      '{ "tests": [{ "name": "答对", "input": "42", "params": { "answer": 42 }, "expect": { "ok": true } }] }',
    );
    await page.getByRole("button", { name: "部署并跑测试" }).click();
    // Its results on 编辑判定器 (2026-11-22).
    await expect(page).toHaveURL(new RegExp(`/judges/${COPIED}/edit$`));
    expect(asked.deploys.at(-1)).toMatchObject({
      code: guessCode,
      judge: {
        name: "猜数字",
        basedOn: GUESS,
        codePublic: "always",
        listing: { listed: true, featurable: false },
      },
    });
  });

  test("自己的判定器页：和别人看到的是同一页，写的是自己用的那一版，多一个编辑，到 /edit 改；不在广场写别人看不到，只有按钮；别人能用时用它发红包也带复制用它发红包的链接（2026-11-22）", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    await openApp(page, `/judges/${MINE}`);
    await expect(
      page.getByRole("heading", { name: "我的猜谜", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("没有加入判定器广场，别人看不到也用不了。"),
    ).toBeVisible();
    // What others see: its rules and code; none of the author's tools.
    await expect(
      page.getByRole("heading", { name: "发红包时的默认值" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "部署新版本" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("link", { name: "复制一份来改" })).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("link", { name: "用它发红包", exact: true }),
    ).toBeVisible();
    // Only one's own takes it: a link would lead others nowhere.
    const arrow = page.getByRole("button", { name: "用它发红包的更多做法" });
    await expect(arrow).toHaveCount(0);
    await page.getByRole("link", { name: "编辑", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/judges/${MINE}/edit$`));
    await expect(
      page.getByRole("heading", { name: "编辑「我的猜谜」", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "部署新版本" }),
    ).toBeVisible();
    // Back to its 判定器页.
    await page.getByRole("link", { name: "判定器页" }).click();
    await expect(page).toHaveURL(new RegExp(`/judges/${MINE}$`));
    state.mine = { ...mineDetail(), listed: true, publicN: 1 };
    await openApp(page, `/judges/${MINE}`);
    await expect(
      page.getByText("没有加入判定器广场，别人看不到也用不了。"),
    ).toHaveCount(0);
    await arrow.click();
    await expect(
      page.getByRole("menuitem", { name: "复制用它发红包的链接" }),
    ).toBeVisible();
    // A newer version waits for its first 红包: which one others use, and
    // when they move on; the button names one's own, and its link is as
    // good as before.
    state.mine = {
      ...state.mine,
      usable: { n: 2, declarations: null, network: null },
    };
    await openApp(page, `/judges/${MINE}`);
    await expect(
      page.getByText(
        "别人现在用第 1 版。你用第 2 版开放一个红包后，别人也换到第 2 版。",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "用第 2 版发红包", exact: true }),
    ).toHaveAttribute("href", `/new?judge=${MINE}`);
    await expect(page.getByText(/^第 2 版 · 代码指纹/)).toBeVisible();
    await expect(arrow).toBeVisible();
    // Theirs is a 旧判定器's: others can't use it, and no link of it is
    // worth passing on.
    state.mine = {
      ...state.mine,
      versions: [{ ...mineVersion(1, 1), protocol: 4 }],
    };
    await openApp(page, `/judges/${MINE}`);
    await expect(
      page.getByText(
        "只有你能用，别人暂时用不了。你用第 2 版开放一个红包后，别人也能用。",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "用第 2 版发红包", exact: true }),
    ).toBeVisible();
    await expect(arrow).toHaveCount(0);
    // Taken down: the reason and what it means; nothing to send with.
    state.mine = {
      ...mineDetail(),
      takenDown: { at: deployedAt, reason: "抄袭别人的判定器" },
    };
    await openApp(page, `/judges/${MINE}`);
    await expect(page.getByText("原因：抄袭别人的判定器")).toBeVisible();
    await expect(
      page.getByText(
        "新的红包选不到它，已经选进草稿的也不能开放；已经开放的照常。",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("没有加入判定器广场，别人看不到也用不了。"),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "用它发红包", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "编辑", exact: true }),
    ).toBeVisible();
    // None that passed its tests yet: what to do, and nothing to send with.
    state.mine = { ...mineDetail(), usable: null, publicN: null, versions: [] };
    await openApp(page, `/judges/${MINE}`);
    await expect(
      page.getByText(
        "还没有能用的版本。到“编辑”里部署一个新版本，测试全过后就能用它发红包。",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "用它发红包", exact: true }),
    ).toHaveCount(0);
  });

  test("我的：每个判定器名字右边只写一个状态；最新一版用不了时写发红包用哪一版", async ({
    page,
  }) => {
    await mockSquare(page, member);
    const base = { ...mineDetail(), listed: true, opened: 3 };
    const latest = { n: 3, deployedAt, passed: true };
    const usable = { n: 3, declarations: null, network: null };
    const takenDown = { at: deployedAt, reason: "抄袭别人的判定器" };
    const old =
      "别人暂时用不了。你也要先按新规则重新跑一遍测试，全过以后才能用它发红包。";
    // What each says under its name; last, what others have of it (§17).
    const cases: [
      string,
      Partial<MyJudgeDetail>,
      string | null,
      string,
      string?,
    ][] = [
      ["正常的", {}, null, "第 3 版 · 开放过 3 个红包"],
      ["撤下的", { takenDown }, "被站长撤下", "第 3 版 · 开放过 3 个红包"],
      [
        "没过的",
        { latest: { ...latest, passed: false }, usable: null, opened: 0 },
        "测试没过",
        "第 3 版 · 还没开放过红包",
      ],
      [
        "撤回的",
        { usable: null, opened: 0 },
        "已撤回",
        "第 3 版 · 还没开放过红包",
      ],
      [
        "用旧版的",
        { latest: { ...latest, passed: false }, usable: { ...usable, n: 2 } },
        null,
        "第 3 版测试没过，发红包时用第 2 版 · 开放过 3 个红包",
      ],
      [
        "退回上一版的",
        { usable: { ...usable, n: 2 } },
        null,
        "第 3 版已撤回，发红包时用第 2 版 · 开放过 3 个红包",
      ],
      [
        "旧规则的",
        {
          usable: { ...usable, old: true },
          uses: { mine: null, others: null, old: true },
        },
        "旧判定器",
        "第 3 版 · 开放过 3 个红包",
        old,
      ],
      [
        "退到前一版的",
        { latest: { ...latest, old: true }, usable: { ...usable, n: 2 } },
        null,
        "第 3 版是按旧规则写的，发红包时用第 2 版 · 开放过 3 个红包",
      ],
      [
        "别人用不了的",
        { uses: { mine: 3, others: null }, outdated: true },
        "别人暂时用不了",
        "第 3 版 · 开放过 3 个红包",
        "只有你能用，别人暂时用不了。你用第 3 版开放一个红包后，别人也能用。",
      ],
      [
        "别人用上一版的",
        { uses: { mine: 3, others: 2 } },
        null,
        "第 3 版 · 开放过 3 个红包",
        "别人现在用第 2 版。你用第 3 版开放一个红包后，别人也换到第 3 版。",
      ],
      [
        "站长固定的",
        { featured: 2, uses: { mine: 3, others: 2, pinned: true } },
        "精选",
        "第 3 版 · 开放过 3 个红包",
        "别人用的是站长固定的第 2 版。",
      ],
      [
        "刚写好的",
        { opened: 0, uses: { mine: 3, others: null, unseen: true } },
        "别人暂时用不了",
        "第 3 版 · 还没开放过红包",
        "只有你能用，别人暂时看不到它。你用它开放一个红包后，它才会出现在广场里。",
      ],
      [
        "没进广场的旧写法",
        {
          opened: 0,
          usable: { ...usable, old: true },
          uses: { mine: null, others: null, old: true, unseen: true },
        },
        "旧判定器",
        "第 3 版 · 还没开放过红包",
        old.replace("别人暂时用不了", "别人暂时看不到它"),
      ],
      ["不维护的", { outdated: true }, "过时", "第 3 版 · 开放过 3 个红包"],
      ["精选的", { featured: 3 }, "精选", "第 3 版 · 开放过 3 个红包"],
      [
        "没加入的",
        { listed: false },
        "没加入广场",
        "第 3 版 · 开放过 3 个红包",
      ],
    ];
    await page.route("**/api/me/judges", (route) =>
      route.fulfill({
        json: {
          items: cases.map(([name, change], index) => ({
            ...base,
            latest,
            usable,
            id: `${MINE.slice(0, -2)}${10 + index}`,
            name,
            ...change,
          })),
        },
      }),
    );
    await openApp(page, "/judges?tab=mine");
    for (const [name, , standing, line, beside] of cases) {
      const row = page.getByRole("link", { name: new RegExp(name) });
      await expect(row).toHaveText(
        new RegExp(
          `${name}${standing ?? ""}${line}${beside ?? ""}$`.replaceAll(
            " ",
            "\\s",
          ),
        ),
      );
    }
  });

  test("判定器页：用它的红包在代码前面，先放四个，全部在弹窗里往下读；版本先露三版，全部 N 版原地展开；读不到红包时整节没有", async ({
    page,
  }) => {
    await mockSquare(page, null);
    const cards = Array.from({ length: 6 }, (_, index) => ({
      ...usedCard,
      id: `cccccccc-0000-4000-8000-00000000000${index}`,
      title: `第 ${index + 1} 个猜数字`,
    }));
    let fail = false;
    let failed = 0;
    await page.route(`**/api/judges/${GUESS}/activities**`, (route) => {
      if (fail) {
        failed += 1;
        return route.fulfill({ status: 503, json: { error: {} } });
      }
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      return route.fulfill({
        json: cursor
          ? { items: cards.slice(5), nextCursor: null }
          : { items: cards.slice(0, 5), nextCursor: "next" },
      });
    });
    await page.route(`**/api/judges/${GUESS}`, (route) =>
      route.fulfill({
        json: {
          judge: {
            ...guessPage,
            versions: [6, 5, 4, 3, 2].map((n) => ({
              n,
              deployedAt,
              opened: n,
            })),
          },
        },
      }),
    );
    await openApp(page, `/judges/${GUESS}`);
    await expect(page.locator("main h2")).toHaveText([
      "参数",
      "发红包时的默认值",
      "用它的红包",
      "代码",
      "版本",
    ]);
    await expect(page.getByText(/^第 \d 个猜数字$/)).toHaveCount(4);
    await page.getByRole("button", { name: "全部", exact: true }).click();
    const all = page.getByRole("dialog", { name: "用它的红包" });
    await expect(all.getByText(/^第 \d 个猜数字$/)).toHaveCount(6);
    await expect(all.getByText("共 6 个").first()).toBeAttached();
    await all.getByRole("button", { name: "关闭" }).click();
    const rows = page.getByRole("button", { name: /^第 \d 版 ·/ });
    await expect(rows).toHaveCount(3);
    await page.getByRole("button", { name: "全部 5 版" }).click();
    await expect(rows).toHaveCount(5);
    await page.getByRole("button", { name: "收起" }).click();
    await expect(rows).toHaveCount(3);
    fail = true;
    await openApp(page, `/judges/${GUESS}`);
    await expect(page.getByRole("heading", { name: "代码" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "用它的红包" })).toHaveCount(
      0,
    );
    // Not tried again under the page: it would push the code down.
    await page.waitForLoadState("networkidle");
    expect(failed).toBe(1);
  });

  test("一版的弹窗：代码指纹和长的代码行都不把窗口撑宽，手机上复制按钮也在里面", async ({
    page,
  }) => {
    await mockSquare(page, null);
    await page.route(`**/api/judges/${GUESS}/versions/2`, (route) =>
      route.fulfill({
        json: {
          code: `export const long = "${"很长的一行".repeat(80)}";`,
          fingerprint: sha256(guessCode),
        },
      }),
    );
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await openApp(page, `/judges/${GUESS}`);
      await page.getByRole("button", { name: /^第 2 版 ·/ }).click();
      const dialog = page.getByRole("dialog", { name: "第 2 版" });
      await expect(dialog.getByText(sha256(guessCode))).toBeVisible();
      const over = await dialog
        .locator(".view-scroll")
        .first()
        .evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(over).toBe(0);
      const box = await dialog.boundingBox();
      const copy = await dialog
        .getByRole("button", { name: /代码指纹/ })
        .boundingBox();
      if (!box || !copy) throw new Error("NO_BOX");
      expect(copy.x + copy.width).toBeLessThanOrEqual(box.x + box.width);
    }
  });

  test("表格参数：列名在参数名下面、第一行上面；一行都没有时不写列名", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    state.mine = {
      ...mineDetail(),
      usable: {
        n: 1,
        declarations: {
          meta: null,
          params: [
            {
              key: "quiz",
              label: "题库",
              type: "table",
              columns: [
                { key: "q", label: "题目", type: "text" },
                { key: "a", label: "答案", type: "text" },
              ],
              maxRows: 5,
            },
          ],
          hongbao: null,
          check: false,
        },
        network: null,
      },
    };
    await openApp(page, `/judges/${MINE}/edit`);
    const table = page.locator("#hb-try-param-quiz");
    const name = table.getByText("题目", { exact: true });
    await expect(table.getByRole("button", { name: "加一行" })).toBeVisible();
    await expect(name).toHaveCount(0);
    await table.getByRole("button", { name: "加一行" }).click();
    const label = await page.getByText("题库", { exact: true }).boundingBox();
    const column = await name.boundingBox();
    const cell = await table
      .getByRole("textbox", { name: "第 1 行的题目" })
      .boundingBox();
    if (!label || !column || !cell) throw new Error("NO_BOX");
    expect(column.y).toBeGreaterThanOrEqual(label.y + label.height);
    expect(cell.y).toBeGreaterThanOrEqual(column.y + column.height);
  });

  test("编辑页：用到后端的写出是哪些网站；自己停用、恢复，站长停用的只写原因", async ({
    page,
  }) => {
    const { asked, state } = await mockSquare(page, member);
    state.backends = [
      {
        origin: "https://game.example.com",
        pushes: true,
        hongbao: 2,
        keysReplacedAt: Date.parse(deployedAt),
        stopped: null,
      },
      {
        origin: "https://old.example.com",
        pushes: false,
        hongbao: 0,
        stopped: { by: "site", at: deployedAt, reason: "乱改结果" },
      },
    ];
    await openApp(page, `/judges/${MINE}/edit`);
    const section = page.getByRole("region", { name: "后端" });
    const rows = section.getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(
      "2 个进行中的红包在用 · 会把结果推送过来",
    );
    await expect(rows.first()).toContainText(
      "不是你换的，可能有人在冒充它，先停用它。",
    );
    await expect(rows.last()).toContainText("现在没有红包在用");
    await expect(rows.last()).not.toContainText("公钥");
    await expect(rows.last()).toContainText("站长停用了它，原因：乱改结果");
    await expect(rows.last().getByRole("button")).toHaveCount(0);
    await rows.last().scrollIntoViewIfNeeded();
    await shot(page, "judge-backends");
    await rows.first().getByRole("button", { name: /^停用/ }).click();
    const stop = page.getByRole("dialog", { name: "停用这个后端？" });
    await expect(stop).toContainText("https://game.example.com");
    await expect(stop).toContainText("正在进行的 2 个红包不会结束。");
    await expect(stop).toContainText("你随时能恢复。");
    await shot(page, "judge-backends-stop");
    await stop.getByRole("button", { name: "停用", exact: true }).click();
    await expect(stop).toHaveCount(0);
    await expect(rows.first()).toContainText("已停用");
    await rows.first().getByRole("button", { name: /^恢复/ }).click();
    const lift = page.getByRole("dialog", { name: "恢复这个后端？" });
    await lift.getByRole("button", { name: "恢复", exact: true }).click();
    await expect(lift).toHaveCount(0);
    await expect(rows.first()).not.toContainText("已停用");
    expect(asked.backends).toEqual([
      "stop https://game.example.com",
      "lift https://game.example.com",
    ]);
  });

  test("编辑页：版本多时先露三版，别人在用的那一版和能撤回的那一版总在", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    state.mine = {
      ...mineDetail(),
      listed: true,
      publicN: 2,
      latest: { n: 7, deployedAt, passed: true },
      usable: { n: 7, declarations: null, network: null },
      versions: [7, 6, 5, 4, 3, 2, 1].map((n) =>
        mineVersion(n, n === 2 ? 4 : 0),
      ),
    };
    await openApp(page, `/judges/${MINE}/edit`);
    const rows = page.getByRole("button", { name: /^第 \d 版 ·/ });
    await expect(rows).toHaveCount(4);
    await expect(rows.last()).toContainText("别人用的是这一版");
    await page.getByRole("button", { name: "全部 7 版" }).click();
    await expect(rows).toHaveCount(7);
  });

  test("去判定器广场挑一个 · 我的：被站长撤下的排在后面，写不能用来发红包，选不了", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    state.mine = {
      ...mineDetail(),
      takenDown: { at: deployedAt, reason: "抄袭别人的判定器" },
    };
    await openApp(page, "/new");
    await page.getByRole("button", { name: /^代码判定/ }).click();
    await page.getByRole("button", { name: /^去判定器广场挑一个/ }).click();
    const dialog = page.getByRole("dialog", { name: "判定器广场" });
    await dialog.getByRole("button", { name: "我的", exact: true }).click();
    const card = dialog.getByRole("button", { name: /我的猜谜/ });
    await expect(card).toContainText("已被站长撤下，不能用来发红包");
    await expect(card).toBeDisabled();
  });

  test("自己的判定器页：参数和试一试（§16.2）用测试全过的最新一版，参数带默认值，发多少照判定器写，试一试按默认值的红包判定；没有测试全过的版本时只写一句", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    const declarations = guessPage.version?.declarations;
    if (!declarations) throw new Error("NO_DECLARATIONS");
    state.mine = {
      ...mineDetail(),
      usable: {
        n: 1,
        declarations: {
          ...declarations,
          meta: { name: "我的猜谜", page: "https://game.example.com/play" },
          hongbao: {
            ...declarations.hongbao,
            title: "猜一猜",
            note: "猜中就领，[开始](#附带网页)",
          },
        },
        network: null,
      },
    };
    const tried: Record<string, unknown>[] = [];
    await page.route(`**/api/me/judges/${MINE}/versions/1/try`, (route) => {
      tried.push(route.request().postDataJSON());
      return route.fulfill({
        json: { ok: true, amount: 30, message: "猜对了" },
      });
    });
    await openApp(page, `/judges/${MINE}/edit`);
    await expect(
      page.getByRole("heading", { name: "参数和试一试" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "用它发红包时用的是第 1 版。下面是这一版的参数和默认值，可以先试一试。",
      ),
    ).toBeVisible();
    await expect(page.locator("#hb-try-param-max")).toHaveValue("100");
    await expect(page.locator("#hb-try-param-answer")).toHaveValue("");
    // 份数 no longer counts (multi-prize §3.6): not listed.
    await expect(
      page.getByText("默认标题：猜一猜", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/^份数/)).toHaveCount(0);
    await expect(page.getByText("默认说明", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "game.example.com ↗" }),
    ).toHaveAttribute("href", "https://game.example.com/play");
    await page.locator("#hb-try-param-answer").fill("42");
    await page.getByRole("button", { name: /^试一试/ }).click();
    await page.getByRole("textbox", { name: "试一试的输入" }).fill("42");
    await page.getByRole("button", { name: "判定", exact: true }).click();
    await expect(page.getByText("会发 0.30 LDC")).toBeVisible();
    await expect(page.getByText("回复：猜对了")).toBeVisible();
    expect(tried).toEqual([
      {
        params: { max: 100, answer: 42 },
        hongbao: { title: "猜一猜", count: 5, minEach: 10, total: 500 },
        input: "42",
      },
    ]);
    state.mine = { ...mineDetail(), usable: null };
    await page.reload();
    await expect(
      page.getByText(
        "还没有测试全过的版本。部署一版测试全过的，就能在这里看参数、试一试。",
      ),
    ).toBeVisible();
  });

  test("金额参数删到 0、删空、前导零、超长都不让页面出错，删到 0 时说要大于 0（2026-10-31，用户：删到 0 整个页面崩溃）", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    const declarations = guessPage.version?.declarations;
    if (!declarations) throw new Error("NO_DECLARATIONS");
    state.mine = {
      ...mineDetail(),
      usable: {
        n: 1,
        declarations: {
          ...declarations,
          params: [
            ...declarations.params,
            {
              key: "small",
              label: "小奖金额",
              type: "money",
              default: 10,
              min: 1,
            },
          ],
        },
        network: null,
      },
    };
    await openApp(page, `/judges/${MINE}/edit`);
    const small = page.locator("#hb-try-param-small");
    await expect(small).toHaveValue("0.10");
    // As one deletes it a key at a time.
    await small.click();
    await small.press("End");
    for (const left of ["0.1", "0.", "0"]) {
      await small.press("Backspace");
      await expect(small).toHaveValue(left);
    }
    await expect(
      page.getByText("小奖金额要大于 0，最多两位小数"),
    ).toBeVisible();
    for (const typed of ["", "00.5", "9".repeat(20), "0.05"]) {
      await small.fill(typed);
      await expect(small).toHaveValue(typed);
    }
    await expect(
      page.getByRole("heading", { name: "参数和试一试" }),
    ).toBeVisible();
  });

  test("自己的判定器页：新部署的一版还没开过红包时，标题下写别人用的是哪一版、怎么换过去，版本上写谁在用；撤回最新的一版先确认，撤回后别人照旧（§17）", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    const versions = [mineVersion(3, 0), mineVersion(2, 1), mineVersion(1, 0)];
    state.mine = {
      ...mineDetail(),
      listed: true,
      publicN: 2,
      withdrawable: 3,
      latest: { n: 3, deployedAt, passed: true },
      usable: { n: 3, declarations: null, network: null },
      versions,
    };
    const withdrawn: number[] = [];
    await page.route(
      `**/api/me/judges/${MINE}/versions/3/withdraw`,
      (route) => {
        withdrawn.push(3);
        state.mine = {
          ...state.mine,
          withdrawable: null,
          usable: { n: 2, declarations: null, network: null },
          versions: versions.map((version) =>
            version.n === 3 ? { ...version, withdrawnAt: deployedAt } : version,
          ),
        };
        return route.fulfill({ json: { judge: state.mine } });
      },
    );
    await openApp(page, `/judges/${MINE}/edit`);
    await expect(
      page.getByText(
        "别人现在用第 2 版。你用第 3 版开放一个红包后，别人也换到第 3 版。",
      ),
    ).toBeVisible();
    const row = (n: number) =>
      page.getByRole("button", { name: new RegExp(`^第 ${n} 版 ·`) });
    const withdrawButton = page.getByRole("button", {
      name: "撤回",
      exact: true,
    });
    await expect(row(3)).toContainText("只有你能用");
    await expect(row(2)).toContainText("别人用的是这一版");
    // 撤回 only on the newest; asked first.
    await expect(withdrawButton).toHaveCount(1);
    await withdrawButton.click();
    const asking = page.getByRole("dialog", { name: "撤回第 3 版？" });
    await expect(asking).toContainText(
      "撤回后这一版不能再用来发红包，也不能恢复，部署次数不退。前面的版本不能再撤回。",
    );
    await asking.getByRole("button", { name: "撤回" }).click();
    await expect(asking).toBeHidden();
    expect(withdrawn).toEqual([3]);
    await expect(
      page.getByText("别人用的是第 2 版。", { exact: true }),
    ).toBeVisible();
    await expect(row(3)).toContainText("已撤回");
    await expect(withdrawButton).toHaveCount(0);
  });

  test("自己的判定器页：在站长精选里，新部署的一版没开过红包时，写别人照样用哪一版、怎么换过去；固定的只写固定在哪一版（§23）", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    const inFeatures = {
      ...mineDetail(),
      listed: true,
      featured: 2,
      publicN: 2,
      latest: { n: 3, deployedAt, passed: true },
      usable: { n: 3, declarations: null, network: null },
      versions: [mineVersion(3, 0), mineVersion(2, 1), mineVersion(1, 1)],
    };
    state.mine = inFeatures;
    await openApp(page, `/judges/${MINE}/edit`);
    await expect(
      page.getByText(
        "站长精选了它。别人现在用第 2 版。你用第 3 版开放一个红包后，别人也换到第 3 版。",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "部署以后，别人照样用第 2 版。你用新版本开放一个红包后，别人也换到新版本。",
      ),
    ).toBeVisible();
    // Opened: the newest is the one others use, and nothing waits.
    state.mine = {
      ...inFeatures,
      featured: 3,
      publicN: 3,
      versions: [mineVersion(3, 1), mineVersion(2, 1), mineVersion(1, 1)],
    };
    await openApp(page, `/judges/${MINE}/edit`);
    await expect(
      page.getByText("站长精选了它，用的是第 3 版。", { exact: true }),
    ).toBeVisible();
    state.mine = { ...inFeatures, pinned: true };
    await openApp(page, `/judges/${MINE}/edit`);
    await expect(
      page.getByText("站长精选了它。别人用的是站长固定的第 2 版。", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText(/^部署以后，别人/)).toHaveCount(0);
  });

  for (const [name, patch, says] of [
    [
      "写别人照样用哪一版",
      {},
      "第 2 版只有你能用，别人照样用第 1 版。你用第 2 版开放一个红包后，别人也换到第 2 版。",
    ],
    [
      "精选的那一版只在旧规则上测试过，写别人暂时用不了",
      { versions: [{ ...mineVersion(1, 1), protocol: 4 }] },
      "第 2 版只有你能用，别人暂时用不了这个判定器。你用第 2 版开放一个红包后，别人也能用。",
    ],
    [
      "已撤下，不写别人怎么用，也不让去发红包",
      {
        listed: false,
        takenDown: { at: deployedAt, reason: "答案写在代码里" },
      },
      null,
    ],
  ] as [string, Partial<MyJudgeDetail>, string | null][])
    test(`自己的判定器页：在站长精选里，部署好新的一版：${name}（§23）`, async ({
      page,
    }) => {
      const { state } = await mockSquare(page, member);
      state.mine = {
        ...mineDetail(),
        listed: true,
        featured: 1,
        publicN: 1,
        versions: [mineVersion(1, 1)],
        ...patch,
      };
      await deploysSecond(page, state);
      await openApp(page, `/judges/${MINE}/edit`);
      await deploySecond(page);
      await expect(page.getByText(/第 2 版 · /).first()).toBeVisible();
      if (says) await expect(page.getByText(says)).toBeVisible();
      else await expect(page.getByText(/只有你能用|别人照样用/)).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "用第 2 版发红包" }),
      ).toHaveCount(says ? 1 : 0);
    });

  for (const [name, protocol, before, standing, after] of [
    [
      "别人照样用原来那一版，用新版本开放一个红包后换过去",
      JUDGE_PROTOCOL,
      "部署以后，别人照样用第 1 版。你用新版本开放一个红包后，别人也换到新版本。",
      "别人现在用第 1 版。你用第 2 版开放一个红包后，别人也换到第 2 版。",
      "第 2 版只有你能用，别人照样用第 1 版。你用第 2 版开放一个红包后，别人也换到第 2 版。",
    ],
    [
      "原来那一版只在旧规则上测试过，写别人要等",
      4,
      "部署以后，别人要等你用新版本开放一个红包，才能用这个判定器。",
      "只有你能用，别人暂时用不了。你用第 2 版开放一个红包后，别人也能用。",
      "第 2 版只有你能用，别人暂时用不了这个判定器。你用第 2 版开放一个红包后，别人也能用。",
    ],
  ] as const)
    test(`自己的判定器页：在广场里时，部署按钮上和部署好以后写别人用哪一版：${name}（§17）`, async ({
      page,
    }) => {
      const { state } = await mockSquare(page, member);
      state.mine = {
        ...mineDetail(),
        listed: true,
        publicN: 1,
        versions: [{ ...mineVersion(1, 1), protocol }],
      };
      await deploysSecond(page, state);
      await openApp(page, `/judges/${MINE}/edit`);
      await expect(page.getByText(before)).toBeVisible();
      // A version others may not use any more is not marked as theirs.
      await expect(page.getByText("别人用的是这一版")).toHaveCount(
        protocol === JUDGE_PROTOCOL ? 1 : 0,
      );
      // Its versions talk to no server and no page: nothing to keep working.
      await expect(page.getByText(/改服务器或附带网页时/)).toHaveCount(0);
      await deploySecond(page);
      await expect(page.getByText(after)).toBeVisible();
      await expect(page.getByText(standing, { exact: true })).toBeVisible();
      await expect(
        page.getByRole("link", { name: "用第 2 版发红包" }),
      ).toHaveAttribute("href", `/new?judge=${MINE}`);
    });

  test("开放过红包、会联网的判定器：部署新版本和写一个新的时，都提醒让旧版照样能用", async ({
    page,
  }) => {
    const { state } = await mockSquare(page, member);
    const network = [{ url: "https://api.example.com/hongbao/" }];
    state.mine = {
      ...mineDetail(),
      opened: 1,
      usable: { n: 1, declarations: null, network },
      versions: [{ ...mineVersion(1, 1), network }],
    };
    await openApp(page, `/judges/${MINE}/edit`);
    await expect(
      page.getByText(
        "开放过的红包会一直用它们开放时的那一版。改服务器或附带网页时，要让旧版也照样能用，不然那些红包会领不到。",
      ),
    ).toBeVisible();
    await openApp(page, "/judges/new");
    await expect(
      page.getByText(
        "开放过的红包会一直用开放时的那一版判定器。这个判定器要是和你别的判定器共用服务器或附带网页，改服务器或网页时，要让旧版也照样能用，不然那些红包会领不到。",
      ),
    ).toBeVisible();
  });

  test("旧判定器有了新版本、还没用它开过红包时（§17）：卡上和判定器页把用它发红包换成原因，判定器页写为什么、等哪一版；发红包里也挑不了", async ({
    page,
  }) => {
    await mockSquare(page, member);
    const updating: SquareJudge = {
      ...guess,
      featured: false,
      old: true,
      updating: 3,
    };
    await page.route("**/api/judges**", (route) => {
      const url = new URL(route.request().url());
      const rest = url.pathname.slice("/api/judges".length);
      if (rest === "")
        return route.fulfill({ json: { items: [updating], nextCursor: null } });
      if (rest === `/${GUESS}`)
        return route.fulfill({
          json: { judge: { ...guessPage, ...updating } satisfies JudgePage },
        });
      return route.fallback();
    });
    await openApp(page, "/judges");
    const card = page.getByRole("article").filter({ hasText: "猜数字" });
    await expect(card).toContainText("作者正在更新，暂时用不了");
    await expect(card.getByText("用它发红包")).toHaveCount(0);
    await card.getByRole("link", { name: "查看" }).click();
    await expect(
      page.getByText(
        "原来的版本是按旧规则写的，不能再用来发新红包。作者部署了新的第 3 版，用它开放一个红包以后，大家就能用。",
      ),
    ).toBeVisible();
    const header = page.locator("header").filter({
      has: page.getByRole("heading", { name: "猜数字", level: 1 }),
    });
    await expect(header.getByText("作者正在更新，暂时用不了")).toBeVisible();
    await expect(header.getByRole("link", { name: "用它发红包" })).toHaveCount(
      0,
    );
    // The 发红包 picker says so in place of 用这个.
    await openApp(page, "/new");
    await page.getByRole("button", { name: /^代码判定/ }).click();
    await page.getByRole("button", { name: /去判定器广场挑一个/ }).click();
    const square = page.getByRole("dialog", { name: "判定器广场" });
    await square.getByRole("button", { name: "大家做的" }).click();
    const picked = square.getByRole("article").filter({ hasText: "猜数字" });
    await expect(picked).toContainText("作者正在更新，暂时用不了");
    await expect(picked.getByRole("button", { name: "用这个" })).toHaveCount(0);
  });

  for (const [name, patch, button, beside, link] of [
    [
      "别人还在用上一版",
      { uses: { mine: 3, others: 2 } },
      "用第 3 版",
      "别人现在用第 2 版。你用第 3 版开放一个红包后，别人也换到第 3 版。",
      true,
    ],
    [
      "别人暂时用不了",
      { old: true, updating: 3, uses: { mine: 3, others: null } },
      "用第 3 版",
      "只有你能用，别人暂时用不了。你用第 3 版开放一个红包后，别人也能用。",
      false,
    ],
  ] as [string, Partial<SquareJudge>, string, string, boolean][])
    test(`作者在广场和选判定器的窗口里看自己的判定器：标我的，写别人的情况，能直接发，用的是自己最新的一版：${name}（§17.3）`, async ({
      page,
    }) => {
      const { state } = await mockSquare(page, member);
      // 我的 read before the last deploy still has 第 2 版; its own read has
      // 第 3 版, which is what goes in.
      const versionOf = (n: number) => ({
        n,
        declarations: null,
        network: null,
      });
      state.mine = {
        ...mineDetail(),
        listed: true,
        opened: 1,
        publicN: 2,
        latest: { n: 3, deployedAt, passed: true },
        usable: versionOf(3),
        versions: [mineVersion(3, 0), mineVersion(2, 1), mineVersion(1, 0)],
      };
      await page.route("**/api/me/judges", (route) =>
        route.fulfill({
          json: { items: [{ ...state.mine, usable: versionOf(2) }] },
        }),
      );
      const code = "export function judge() { return { ok: false, v: 3 }; }";
      const read: string[] = [];
      await page.route(`**/api/me/judges/${MINE}/versions/*`, (route) => {
        const n = new URL(route.request().url()).pathname.split("/").at(-1);
        read.push(n ?? "");
        return route.fulfill({
          json: {
            code,
            tests: '{ "tests": [] }',
            versions: {
              next: 4,
              versions: [
                {
                  n: 3,
                  fingerprint: sha256(code),
                  at: deployedAt,
                  testsDigest: sha256('{ "tests": [] }'),
                  passed: true,
                  protocol: JUDGE_PROTOCOL,
                },
              ],
            },
            declarations: null,
          },
        });
      });
      const own: SquareJudge = {
        ...guess,
        id: MINE,
        name: "我的猜谜",
        author: { ...maker, username: "me" },
        featured: false,
        ...patch,
      };
      await page.route("**/api/judges?**", (route) =>
        route.fulfill({ json: { items: [own, guess], nextCursor: null } }),
      );
      await openApp(page, "/judges");
      const cardOf = (text: string) =>
        page.getByRole("article").filter({ hasText: text });
      const card = cardOf("我的猜谜");
      await expect(card.getByText("我的", { exact: true })).toBeVisible();
      await expect(card.getByText(beside, { exact: true })).toBeVisible();
      await expect(card).not.toContainText("作者");
      await expect(
        card.getByRole("link", { name: `${button}发红包`, exact: true }),
      ).toHaveAttribute("href", `/new?judge=${MINE}`);
      // Its link is worth passing on only while others can use it.
      await expect(
        card.getByRole("button", { name: "用它发红包的更多做法" }),
      ).toHaveCount(link ? 1 : 0);
      // Another's is as it was.
      await expect(
        cardOf("猜数字").getByText("我的", { exact: true }),
      ).toHaveCount(0);
      await expect(
        cardOf("猜数字").getByRole("link", { name: "用它发红包" }),
      ).toBeVisible();
      await card
        .getByRole("link", { name: `${button}发红包`, exact: true })
        .click();
      await expect(page.getByText("我的 · 第 3 版")).toBeVisible();
      expect(read).toEqual(["3"]);
      // The same from the 发红包 window.
      await openApp(page, "/new");
      await page.getByRole("button", { name: /^代码判定/ }).click();
      await page.getByRole("button", { name: /去判定器广场挑一个/ }).click();
      const square = page.getByRole("dialog", { name: "判定器广场" });
      await square.getByRole("button", { name: "大家做的" }).click();
      const picked = square
        .getByRole("article")
        .filter({ hasText: "我的猜谜" });
      await expect(picked.getByText(beside, { exact: true })).toBeVisible();
      await picked.getByRole("button", { name: button, exact: true }).click();
      await expect(square).toBeHidden();
      await expect(page.getByText("我的 · 第 3 版")).toBeVisible();
      expect(new Set(read)).toEqual(new Set(["3"]));
    });

  test("子页面的返回（§17.5）：判定器页标题上面是 ‹ 判定器广场；从广场点进来的退回去，页签照旧；直接打开的去判定器广场", async ({
    page,
  }) => {
    await mockSquare(page, member);
    await openApp(page, "/judges?tab=featured");
    await page
      .getByRole("article")
      .filter({ hasText: "猜数字" })
      .getByRole("link", { name: "查看" })
      .click();
    await expect(page).toHaveURL(new RegExp(`/judges/${GUESS}$`));
    const back = page.getByRole("link", { name: "‹ 判定器广场" });
    await expect(back).toHaveAttribute("href", "/judges");
    await back.click();
    await expect(page).toHaveURL(/\/judges\?tab=featured$/);
    await expect(
      page.getByRole("button", { name: "站长精选" }),
    ).toHaveAttribute("aria-pressed", "true");
    // Opened straight: the 广场 opened, not a step out of the site.
    await openApp(page, `/judges/${GUESS}`);
    await page.getByRole("link", { name: "‹ 判定器广场" }).click();
    await expect(page).toHaveURL(/\/judges$/);
    await expect(
      page.getByRole("heading", { name: "判定器广场", level: 1 }),
    ).toBeVisible();
  });

  test("自己的判定器页：加入判定器广场先确认，能不勾允许精选；退出也先确认；被站长撤下时写原因，开关灰掉；顶上能自己写一个", async ({
    page,
  }) => {
    const { asked, state } = await mockSquare(page, member);
    await openApp(page, `/judges/${MINE}/edit`);
    await expect(page.getByText("第 1 版 · 还没发过红包")).toBeVisible();
    // 部署新版本 says where writing one is told too (§16.2).
    await expect(
      page.getByRole("link", { name: "本地开发包 ↗", exact: true }),
    ).toBeVisible();
    const join = page.getByRole("switch", { name: "加入判定器广场" });
    await expect(join).toHaveAccessibleDescription(
      "加入后别人能看代码、用它发红包。",
    );
    await join.click();
    const dialog = page.getByRole("dialog", { name: "加入判定器广场？" });
    await expect(dialog).toContainText(
      "代码会一直公开，改不回来；别人能看代码、用它发红包。",
    );
    const allow = dialog.getByRole("switch", { name: "允许站长选入精选" });
    await expect(allow).toHaveAttribute("aria-checked", "true");
    await allow.click();
    await dialog.getByRole("button", { name: "加入" }).click();
    await expect(dialog).toBeHidden();
    expect(asked.listings.at(-1)).toEqual({ listed: true, featurable: false });
    await expect(join).toHaveAttribute("aria-checked", "true");
    await expect(
      page.getByText(
        "只有你能用，别人暂时看不到它。你用它开放一个红包后，它才会出现在广场里。",
      ),
    ).toBeVisible();
    await join.click();
    const leave = page.getByRole("dialog", { name: "退出判定器广场？" });
    await expect(leave).toContainText(
      "新的红包不能再选它；已经开放的红包不受影响，已经选进草稿的照样能开放。代码还是一直公开。",
    );
    await leave.getByRole("button", { name: "退出" }).click();
    await expect(leave).toBeHidden();
    expect(asked.listings.at(-1)).toEqual({ listed: false, featurable: false });
    // Taken down: the 站长's reason, and no joining.
    state.mine = {
      ...state.mine,
      takenDown: { at: deployedAt, reason: "抄袭别人的判定器" },
    };
    await page.reload();
    await expect(page.getByText("已被站长撤下")).toBeVisible();
    await expect(page.getByText("原因：抄袭别人的判定器")).toBeVisible();
    await expect(
      page.getByRole("switch", { name: "加入判定器广场" }),
    ).toBeDisabled();
    await openApp(page, "/judges");
    await page.getByRole("link", { name: "自己写一个" }).click();
    await expect(page).toHaveURL(/\/judges\/new$/);
    await expect(page.locator("#hb-judge-name")).toHaveValue("");
    await expect(page.getByText(/^基于 @/)).toHaveCount(0);
  });

  test("发红包第 2 步：在广场弹窗的站长精选里挑别人的判定器，收起的卡写站长精选，查看代码是只读弹窗；草稿存判定器和版本，不发测试", async ({
    page,
  }) => {
    const { asked } = await mockSquare(page, member);
    await openApp(page, "/new");
    await page.getByRole("button", { name: /^代码判定/ }).click();
    // Two ways only (§16.3): no cards of the 广场 or of one's own here.
    await expect(page.getByRole("group", { name: "站长精选" })).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: /^自己写一个/ }),
    ).toHaveAttribute("href", "/judges/new");
    await page.getByRole("button", { name: /^去判定器广场挑一个/ }).click();
    const square = page.getByRole("dialog", { name: "判定器广场" });
    // It opens on 站长精选 (§8).
    await expect(
      square.getByRole("button", { name: "站长精选" }),
    ).toHaveAttribute("aria-pressed", "true");
    const card = square.getByRole("article").filter({ hasText: "猜数字" });
    await expect(card).toContainText("@maker");
    await card.getByRole("button", { name: "用这个" }).click();
    await expect(square).toBeHidden();
    await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
    await page.getByRole("button", { name: "查看代码" }).click();
    const code = page.getByRole("dialog", { name: "代码" });
    await expect(code).toContainText("判定器「猜数字」· @maker · 第 2 版");
    await expect(code.getByRole("textbox")).toContainText(
      "submission.params.answer",
    );
    await code.getByRole("button", { name: "关闭" }).click();
    await expect(code).toBeHidden();
    await page.getByRole("button", { name: "下一步" }).first().click();
    // Its default pool for 发多少 (§4); 份数 and 每份至少 no longer count.
    await expect(page.locator("#hb-code-total")).toHaveValue("5.00");
    // Then its params (§6).
    await page.getByRole("button", { name: "下一步" }).first().click();
    await expect(page.locator("#hb-param-max")).toHaveValue("100");
    await page.locator("#hb-param-answer").fill("42");
    await expect(page.locator("#hb-param-answer")).toHaveValue("42");
    await page.getByRole("button", { name: "下一步" }).first().click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => asked.saved.length).toBe(1);
    expect(asked.saved[0]?.activity.judge).toMatchObject({
      judgeId: GUESS,
      version: 2,
      code: guessCode,
      tests: "",
      params: { max: 100, answer: 42 },
    });
    expect(asked.saved[0]?.activity.judge).not.toHaveProperty("name");
  });

  test("密钥参数（judge-key）：判定器页写发给哪；表单里是密码框，标不公开，写发给哪、代码读不到、结束后删除；没填不能下一步；存草稿时密钥单独发，不在参数里", async ({
    page,
  }) => {
    const { asked } = await mockSquare(page, member);
    const AI = "https://api.openai.com/v1/";
    const keyed: JudgePage = {
      ...guessPage,
      version: guessPage.version && {
        ...guessPage.version,
        declarations: guessPage.version.declarations && {
          ...guessPage.version.declarations,
          params: [
            ...guessPage.version.declarations.params,
            {
              key: "ai",
              label: "AI 密钥",
              hint: "在服务商后台建一个",
              type: "key",
              to: AI,
            },
          ],
        },
      },
    };
    await page.route(`**/api/judges/${GUESS}`, (route) =>
      route.fulfill({ json: { judge: keyed } }),
    );
    await openApp(page, `/judges/${GUESS}`);
    await expect(
      page.getByText(`AI 密钥（密钥，发红包的人自己填，不公开，只发给 ${AI}）`),
    ).toBeVisible();
    await expect(page.getByText("答案（整数，结束后公开）")).toBeVisible();
    await openApp(page, "/new");
    await page.getByRole("button", { name: /^代码判定/ }).click();
    await page.getByRole("button", { name: /^去判定器广场挑一个/ }).click();
    const square = page.getByRole("dialog", { name: "判定器广场" });
    await square
      .getByRole("article")
      .filter({ hasText: "猜数字" })
      .getByRole("button", { name: "用这个" })
      .click();
    await expect(square).toBeHidden();
    await toParams(page);
    const box = page.locator("#hb-param-ai");
    await expect(box).toHaveAttribute("type", "password");
    await expect(
      page.getByRole("button", { name: "不公开" }),
    ).toHaveAccessibleDescription(
      `判定器的代码读不到它，也不会公开；只会发给 ${AI}，红包结束后删除。`,
    );
    await expect(
      page.getByText(
        `只会发给 ${AI}，判定器的代码读不到。保存后不再显示，红包结束后删除。调用产生的费用算在这个密钥的账户上。`,
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "结束后公开" }),
    ).toBeVisible();
    await page.locator("#hb-param-answer").fill("42");
    await page.getByRole("button", { name: "下一步" }).first().click();
    await expect(
      page.getByText("还没填AI 密钥", { exact: true }),
    ).toBeVisible();
    await box.fill("sk-test");
    await page.getByRole("button", { name: "下一步" }).first().click();
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => asked.saved.length).toBe(1);
    expect(asked.saved[0]?.activity.judge).toMatchObject({
      keys: { ai: "sk-test" },
      params: { max: 100, answer: 42 },
    });
  });

  test("去判定器广场挑一个：弹窗里挑联网的判定器先问这个判定器会联网，返回就不选；我知道，继续用以后草稿记住确认过的地址", async ({
    page,
  }) => {
    const { asked } = await mockSquare(page, member);
    await openApp(page, "/new");
    await page.getByRole("button", { name: /^代码判定/ }).click();
    await page.getByRole("button", { name: "去判定器广场挑一个" }).click();
    const square = page.getByRole("dialog", { name: "判定器广场" });
    await expect(
      square.getByRole("link", { name: "在新页面看判定器广场 ↗" }),
    ).toHaveAttribute("target", "_blank");
    await square.getByRole("button", { name: "大家做的" }).click();
    const online = square.getByRole("article").filter({ hasText: "联网问答" });
    await expect(online.getByRole("link", { name: "查看 ↗" })).toBeVisible();
    await online.getByRole("button", { name: "用这个" }).click();
    const ask = page.getByRole("dialog", { name: "这个判定器会联网" });
    await expect(ask).toContainText(
      "它会把领的人提交的内容发到 https://api.example.com/hb/。那不是本站，也不是你的网站。",
    );
    await expect(ask).toContainText(
      "判定结果由对方的网站决定，对方随时能改，可能让奖池被领走，或者谁都领不到。",
    );
    await expect(ask).toContainText("只在你信任 @maker 时使用。");
    await ask.getByRole("button", { name: "返回" }).click();
    await expect(page.getByText("@maker · 第 1 版")).toHaveCount(0);
    await page.getByRole("button", { name: "去判定器广场挑一个" }).click();
    await page
      .getByRole("dialog", { name: "判定器广场" })
      .getByRole("button", { name: "大家做的" })
      .click();
    await page
      .getByRole("dialog", { name: "判定器广场" })
      .getByRole("article")
      .filter({ hasText: "联网问答" })
      .getByRole("button", { name: "用这个" })
      .click();
    await page
      .getByRole("dialog", { name: "这个判定器会联网" })
      .getByRole("button", { name: "我知道，继续用" })
      .click();
    await expect(page.getByText("@maker · 第 1 版")).toBeVisible();
    await page.locator("#hb-code-prompt").click();
    await page.keyboard.press("Enter");
    await page.locator("#hb-code-total").fill("1.00");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => asked.saved.length).toBe(1);
    expect(asked.saved[0]?.activity.judge).toMatchObject({
      judgeId: NETWORKED,
      version: 1,
      networkAck: ["https://api.example.com/hb/"],
    });
  });

  test("收后端推送的判定器：判定器页和确认窗口写明是哪个网站，确认过的记进草稿", async ({
    page,
  }) => {
    const { asked, state } = await mockSquare(page, member);
    state.hooks = {
      names: ["onUserSubmit", "onBackendEvent"],
      backend: "https://game.example.com",
      only: [],
    };
    await openApp(page, `/judges/${NETWORKED}`);
    const section = page.locator("section", {
      has: page.getByRole("heading", { name: "联网", exact: true }),
    });
    await expect(section.getByRole("listitem")).toHaveText([
      "https://game.example.com · 会把结果推送过来",
    ]);
    await expect(section).toContainText(
      "判定器按这个网站推送过来的结果判定，由对方决定发不发、发多少，对方随时能改。",
    );
    await shot(page, "judge-backend-page");
    await page
      .getByRole("link", { name: "用它发红包", exact: true })
      .first()
      .click();
    const ask = page.getByRole("dialog", { name: "这个判定器会联网" });
    await expect(ask).toContainText(
      "它会按 https://game.example.com 推送的结果判定。那不是本站，也不是你的网站。",
    );
    await shot(page, "judge-backend-ask");
    await ask.getByRole("button", { name: "我知道，继续用" }).click();
    await expect(page.getByText("@maker · 第 1 版")).toBeVisible();
    await page.locator("#hb-code-prompt").click();
    await page.keyboard.press("Enter");
    await page.locator("#hb-code-total").fill("1.00");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => asked.saved.length).toBe(1);
    expect(asked.saved[0]?.activity.judge).toMatchObject({
      networkAck: ["https://game.example.com"],
    });
  });

  test("公告和过时（§20）：作者写公告、按保存就生效；标为过时一按就存", async ({
    page,
  }) => {
    const { asked } = await mockSquare(page, member);
    await openApp(page, `/judges/${MINE}/edit`);
    const section = page.locator("section", {
      has: page.getByRole("heading", { name: "公告" }),
    });
    await section.getByLabel(/公告/).fill("  服务器周六晚上维护一小时。");
    await section.getByRole("button", { name: "保存" }).click();
    await expect(section.getByText("已保存")).toBeVisible();
    expect(asked.notices).toEqual([
      { notice: "服务器周六晚上维护一小时。", outdated: false },
    ]);
    await section.getByRole("switch", { name: "标为过时" }).click();
    await expect(
      section.getByRole("switch", { name: "标为过时" }),
    ).toBeChecked();
    expect(asked.notices[1]).toEqual({
      notice: "服务器周六晚上维护一小时。",
      outdated: true,
    });
  });

  test("别人的判定器标为过时、有公告：卡上写过时，判定器页先写公告，用它发红包先看公告再继续", async ({
    page,
  }) => {
    await mockSquare(page, member);
    const notice = { text: "多轮版在另一个判定器里。", at: deployedAt };
    const day = `${new Date(deployedAt).getMonth() + 1}月${new Date(deployedAt).getDate()}日`;
    await page.route("**/api/judges?**", (route) =>
      route.fulfill({
        json: {
          items: [{ ...guess, outdated: true, notice }],
          nextCursor: null,
        },
      }),
    );
    await page.route(`**/api/judges/${GUESS}`, (route) =>
      route.fulfill({
        json: { judge: { ...guessPage, outdated: true, notice } },
      }),
    );
    await openApp(page, "/judges");
    await expect(
      page
        .getByRole("article")
        .filter({ hasText: guess.name })
        .getByText("过时"),
    ).toBeVisible();
    await openApp(page, `/judges/${GUESS}`);
    await expect(page.getByText(`作者公告 · ${day}`)).toBeVisible();
    await expect(page.getByText("作者已把它标为过时。")).toBeVisible();
    await openApp(page, `/new?judge=${GUESS}`);
    const asking = page.getByRole("dialog", {
      name: "作者把这个判定器标为过时",
    });
    await expect(asking.getByText("多轮版在另一个判定器里。")).toBeVisible();
    await asking.getByRole("button", { name: "我知道，继续用" }).click();
    await expect(asking).toBeHidden();
    await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
  });

  test("用它发红包（别人的）：/new?judge= 到第 2 步，挑好它，上面写接下来先填发多少再填参数", async ({
    page,
  }) => {
    await mockSquare(page, member);
    await openApp(page, `/new?judge=${GUESS}`);
    await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
    await expect(page.locator("#hb-judge-hint")).toHaveText(
      "判定器已经替你选好了。接下来先填发多少，再填参数。",
    );
    await toParams(page);
    await expect(page.locator("#hb-param-max")).toHaveValue("100");
  });

  // 选项联动 (judge-square §3): an option sets other params and says more.
  test("选项联动：选了难度，最大跟着变、说明换成这一项的；之后还能手动改；判定器页写每个选项改什么", async ({
    page,
  }) => {
    await mockSquare(page, member);
    const version = guessPage.version;
    if (!version?.declarations) throw new Error("GUESS_VERSION_MISSING");
    const linked: JudgePage = {
      ...guessPage,
      version: {
        ...version,
        declarations: {
          ...version.declarations,
          params: [
            {
              key: "level",
              label: "难度",
              type: "choice",
              default: "easy",
              hint: "选一个难度",
              options: [
                {
                  value: "easy",
                  label: "简单",
                  hint: "范围小，适合新手",
                  set: { max: 100 },
                },
                { value: "hard", label: "困难", set: { max: 500 } },
              ],
            },
            ...version.declarations.params,
          ],
        },
      },
    };
    await page.route(`**/api/judges/${GUESS}`, (route) =>
      route.fulfill({ json: { judge: linked } }),
    );
    await openApp(page, `/new?judge=${GUESS}`);
    await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
    await toParams(page);
    const max = page.locator("#hb-param-max");
    // As it came: the defaults; the chosen option's hint.
    await expect(max).toHaveValue("100");
    await expect(page.getByText("范围小，适合新手")).toBeVisible();
    await page.getByRole("button", { name: "困难" }).click();
    await expect(max).toHaveValue("500");
    await expect(page.getByText("选一个难度")).toBeVisible();
    await expect(page.getByText("范围小，适合新手")).toHaveCount(0);
    await max.fill("300");
    await expect(max).toHaveValue("300");
    await page.getByRole("button", { name: "简单" }).click();
    await expect(max).toHaveValue("100");
    await openApp(page, `/judges/${GUESS}`);
    await expect(
      page.getByText("选简单：最大 100。范围小，适合新手", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("选困难：最大 500", { exact: true }),
    ).toBeVisible();
  });

  test("站长在别人的判定器页撤下它：原因必填，撤下后页上写原因，能恢复", async ({
    page,
  }) => {
    await mockSquare(page, { ...member, isAdmin: true });
    let shown: JudgePage = guessPage;
    const sent: { path: string; body: unknown }[] = [];
    await page.route(`**/api/judges/${GUESS}`, (route) =>
      route.fulfill({ json: { judge: shown } }),
    );
    await page.route("**/api/admin/judges/**", (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      sent.push({
        path,
        body: request.postData() ? request.postDataJSON() : undefined,
      });
      shown = path.endsWith("/take-down")
        ? {
            ...guessPage,
            listed: false,
            takenDown: { at: deployedAt, reason: "抄袭别人的判定器" },
          }
        : guessPage;
      return route.fulfill({ json: { ok: true } });
    });
    await openApp(page, `/judges/${GUESS}`);
    await page.getByRole("button", { name: "撤下" }).click();
    const dialog = page.getByRole("dialog", { name: "从判定器广场撤下？" });
    await expect(dialog).toContainText(
      "新的红包选不到它，已经选进草稿的也不能开放；已经开放的照常。作者会看到原因。",
    );
    const reason = dialog.getByRole("textbox", { name: "原因" });
    await expect(reason).toHaveAccessibleDescription(
      "作者看得到，最多 100 个字",
    );
    await dialog.getByRole("button", { name: "撤下" }).click();
    await expect(dialog.getByText("请写原因")).toBeVisible();
    expect(sent).toHaveLength(0);
    await reason.fill("抄袭别人的判定器");
    await dialog.getByRole("button", { name: "撤下" }).click();
    await expect(dialog).toBeHidden();
    expect(sent.at(-1)).toEqual({
      path: `/api/admin/judges/${GUESS}/take-down`,
      body: { reason: "抄袭别人的判定器" },
    });
    await expect(page.getByText("原因：抄袭别人的判定器")).toBeVisible();
    await page.getByRole("button", { name: "恢复" }).click();
    await page
      .getByRole("dialog", { name: "恢复到判定器广场？" })
      .getByRole("button", { name: "恢复" })
      .click();
    await expect(page.getByRole("button", { name: "撤下" })).toBeVisible();
    expect(sent.at(-1)?.path).toBe(`/api/admin/judges/${GUESS}/restore`);
  });
});

test.describe("代码判定的允许加注（raise-design §10）", () => {
  for (const declared of [true, false])
    test(`判定器${declared ? "声明了：从🐟额发时能打开，存下的带上" : "没声明：没有这一项，存下的不带"}`, async ({
      page,
    }) => {
      const { asked } = await mockSquare(page, member);
      const version = guessPage.version;
      if (!version?.declarations) throw new Error("GUESS_VERSION_MISSING");
      const declarations = {
        ...version.declarations,
        meta: { name: "猜数字", ...(declared ? { raise: true as const } : {}) },
      };
      await page.route(`**/api/judges/${GUESS}`, (route) =>
        route.fulfill({
          json: {
            judge: { ...guessPage, version: { ...version, declarations } },
          },
        }),
      );
      await page.route("**/api/me/balance/hongbao", (route) =>
        route.fulfill({
          json: {
            enabled: true,
            available: true,
            availableMinor: 1_000_000,
            code: { deploysLeft: 7, deployLimit: 10 },
            raise: true,
          },
        }),
      );
      await openApp(page, `/new?judge=${GUESS}`);
      await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
      const next = page.getByRole("button", { name: "下一步" }).first();
      await next.click();
      await expect(page.locator("#hb-code-total")).toBeVisible();
      const toggle = page.getByRole("switch", { name: "允许加注" });
      await expect(toggle).toHaveCount(declared ? 1 : 0);
      if (declared) {
        await expect(toggle).toHaveAccessibleDescription(
          "登录的人都能用自己的🐟额给奖池加金额，结束时没发完的都退给你。你自己随时能加注，不用打开这个。开放后也能改。",
        );
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-checked", "true");
      }
      await next.click();
      await page.locator("#hb-param-answer").fill("42");
      await next.click();
      await page.getByRole("button", { name: "存草稿" }).first().click();
      await expect.poll(() => asked.saved.length).toBe(1);
      const saved = asked.saved[0]?.activity as
        | { allowRaise?: boolean }
        | undefined;
      expect(saved?.allowRaise).toBe(declared ? true : undefined);
    });
});

test.describe("判定器带的附带网页（judge-page §4、§11.9）", () => {
  const carried = "https://game.example.com/play";

  /** 猜数字 carrying a page; 附带网页's switch on, PLUS or not. */
  async function mockCarried(
    page: Page,
    user: MockUser,
    meta: { page?: string; sealed?: true } = { page: carried },
  ) {
    const { asked } = await mockSquare(page, user);
    const version = guessPage.version;
    if (!version?.declarations) throw new Error("GUESS_VERSION_MISSING");
    const withPage: JudgePage = {
      ...guessPage,
      page: carried,
      version: {
        ...version,
        declarations: {
          ...version.declarations,
          meta: { name: "猜数字", ...meta },
          hongbao: {
            ...version.declarations.hongbao,
            title: "猜数字红包",
            note: "猜 1 到 100 之间的数。\n\n[打开网页参与游戏](#附带网页)",
            pageAutoOpen: true,
          },
        },
      },
    };
    await page.route("**/api/judges**", (route) => {
      const url = new URL(route.request().url());
      const rest = url.pathname.slice("/api/judges".length);
      if (rest === "")
        return route.fulfill({
          json: { items: [{ ...guess, page: carried }], nextCursor: null },
        });
      if (rest === `/${GUESS}`)
        return route.fulfill({ json: { judge: withPage } });
      return route.fallback();
    });
    await page.route("**/api/me/balance/hongbao", (route) =>
      route.fulfill({
        json: {
          enabled: true,
          available: true,
          availableMinor: 1_000_000,
          code: { deploysLeft: 7, deployLimit: 10 },
          // Everyone's while the switch is on (2026-10-30).
          page: true,
          pageEnabled: true,
        },
      }),
    );
    return asked;
  }

  /** From /new?judge=: 猜数字 picked, its params and 发多少 filled. */
  async function pickGuess(page: Page) {
    await openApp(page, `/new?judge=${GUESS}`);
    await expect(page.getByText("站长精选 · 第 2 版")).toBeVisible();
    await toParams(page);
    await page.locator("#hb-param-answer").fill("42");
    await page.getByRole("button", { name: "下一步" }).first().click();
  }

  const saveDraft = async (page: Page, count: number, asked: Asked) => {
    await page.getByRole("button", { name: "存草稿" }).first().click();
    await expect.poll(() => asked.saved.length).toBe(count);
    return asked.saved[count - 1]?.activity as { pageUrl?: string };
  };

  test("判定器带的标题和说明（judge-square §4.1）：挑了就替你填好，说明自己展开；判定器页写默认标题，默认说明悬停看全文", async ({
    page,
  }) => {
    await mockCarried(page, member);
    await pickGuess(page);
    await expect(page.locator("#hb-title")).toHaveValue("猜数字红包");
    await expect(page.locator("#hb-before-info")).toHaveValue(
      "猜 1 到 100 之间的数。\n\n[打开网页参与游戏](#附带网页)",
    );
    await openApp(page, `/judges/${GUESS}`);
    await expect(page.getByText("默认标题：猜数字红包")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "默认说明" }),
    ).toHaveAccessibleDescription(
      "猜 1 到 100 之间的数。 [打开网页参与游戏](#附带网页)",
    );
  });

  test("广场的卡上写有附带网页，判定器页参数下面一行地址，新标签页打开", async ({
    page,
  }) => {
    await mockCarried(page, member);
    await openApp(page, "/judges");
    const card = page.getByRole("article").filter({ hasText: "猜数字" });
    await expect(
      card.getByRole("button", { name: "有附带网页" }),
    ).toHaveAccessibleDescription(
      "用它发红包时，红包会带上这个判定器的附带网页。",
    );
    await card.getByRole("link", { name: "查看" }).click();
    const link = page.getByRole("link", { name: "game.example.com ↗" });
    await expect(link).toHaveAttribute("href", carried);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(page.getByText(/^附带网页：/)).toBeVisible();
  });

  test("没开通 PLUS 也一样（附带网页人人都能用）：替你填好、能改，没有 PLUS 标签；清空就不带", async ({
    page,
  }) => {
    const asked = await mockCarried(page, { ...viewer, balance: true });
    await pickGuess(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const field = sheet.locator("#hb-page");
    await expect(field).toHaveValue(carried);
    await expect(field).not.toHaveAttribute("readonly", "");
    await expect(
      sheet.getByText(
        "判定器带的网页，可以改成别的，也可以删掉。开放后到结束前不能改。",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(sheet.getByText("PLUS", { exact: true })).toHaveCount(0);
    await field.fill("");
    await sheet.getByRole("button", { name: "完成" }).click();
    expect(await saveDraft(page, 1, asked)).not.toHaveProperty("pageUrl");
  });

  test("开通了 PLUS：替你填好，照旧能改，下面写可以改成别的", async ({
    page,
  }) => {
    const asked = await mockCarried(page, member);
    await pickGuess(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const field = sheet.locator("#hb-page");
    await expect(field).toHaveValue(carried);
    await expect(field).not.toHaveAttribute("readonly", "");
    await expect(
      sheet.getByText(
        "判定器带的网页，可以改成别的，也可以删掉。开放后到结束前不能改。",
        {
          exact: false,
        },
      ),
    ).toBeVisible();
    await field.fill("https://my.example.com/");
    await sheet.getByRole("button", { name: "完成" }).click();
    expect((await saveDraft(page, 1, asked)).pageUrl).toBe(
      "https://my.example.com/",
    );
  });

  test("结束前保密的判定器（judge-wake §5）：附带网页固定是它自带的，不能改，写清为什么；第 2 步先说清结束前看不到、不能提前结束", async ({
    page,
  }) => {
    const asked = await mockCarried(page, member, {
      page: carried,
      sealed: true,
    });
    await openApp(page, `/new?judge=${GUESS}`);
    await expect(
      page.getByText(
        "这个判定器会让大家的提交在结束前保密，红包站不给你看；有别人提交过以后，不能提前结束。",
      ),
    ).toBeVisible();
    await toParams(page);
    await page.locator("#hb-param-answer").fill("42");
    await page.getByRole("button", { name: "下一步" }).first().click();
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const field = sheet.locator("#hb-page");
    await expect(field).toHaveValue(carried);
    await expect(field).toHaveAttribute("readonly", "");
    await expect(
      sheet.getByText(
        "这个判定器会让大家的提交在结束前保密，所以附带网页只能用它自带的，不能改。",
      ),
    ).toBeVisible();
    // Whether it opens by itself is still the sender's.
    await expect(
      sheet.getByRole("switch", { name: "打开红包页时自动打开" }),
    ).toBeEnabled();
    await sheet.getByRole("button", { name: "完成" }).click();
    expect((await saveDraft(page, 1, asked)).pageUrl).toBe(carried);
  });

  test("结束前保密的判定器没有自带网页（judge-wake §5）：附带网页空着，不能填，写清为什么", async ({
    page,
  }) => {
    const asked = await mockCarried(page, member, { sealed: true });
    await pickGuess(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const field = sheet.locator("#hb-page");
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("readonly", "");
    await expect(
      sheet.getByText(
        "这个判定器会让大家的提交在结束前保密，附带网页只能用它自带的；它没有，所以这里不能填。",
      ),
    ).toBeVisible();
    await sheet.getByRole("button", { name: "完成" }).click();
    expect(await saveDraft(page, 1, asked)).not.toHaveProperty("pageUrl");
  });

  test("判定器建议打开红包页时自动打开（attached-page §2.7）：挑了就替你打开，开关下写这个判定器建议打开，能关；判定器页也写", async ({
    page,
  }) => {
    const asked = await mockCarried(page, member);
    await pickGuess(page);
    await page.getByRole("button", { name: /更多设置/ }).click();
    const sheet = page.getByRole("dialog", { name: "更多设置" });
    const byItself = sheet.getByRole("switch", {
      name: "打开红包页时自动打开",
    });
    await expect(byItself).toBeChecked();
    await expect(
      sheet.getByText(
        "第一次打开某个网站前，仍会先问看的人。看的人自己关掉过，下次就不再自动打开。开放后到结束前不能改。这个判定器建议打开。",
      ),
    ).toBeVisible();
    await byItself.click();
    await expect(byItself).not.toBeChecked();
    await byItself.click();
    await sheet.getByRole("button", { name: "完成" }).click();
    expect(await saveDraft(page, 1, asked)).toMatchObject({
      pageUrl: carried,
      pageAutoOpen: true,
    });
    await openApp(page, `/judges/${GUESS}`);
    await expect(
      page.getByText("建议进入红包页时自动打开附带网页", { exact: true }),
    ).toBeVisible();
  });
});
