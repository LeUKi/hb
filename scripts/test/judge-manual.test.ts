import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  END_EXAMPLE,
  manualExamples,
  PARAMS_EXAMPLE,
  ROUNDS_EXAMPLE,
} from "../../apps/web/src/components/help/code-examples";
import { checkCommand } from "../../kit/cli/index.mjs";

// The manual (kit/AGENTS.md) is what an AI copies its code from: every
// example it marks with <!-- 例子：… --> is checked here as the site would on
// 部署, with tests of its own.

const kitDir = join(import.meta.dirname, "../../kit");
const agents = readFileSync(join(kitDir, "AGENTS.md"), "utf8");
const DAY = 24 * 60 * 60_000;
const OPENED = Date.parse("2026-10-24T11:00:00+08:00");
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** The code block after the mark. */
function block(mark: string) {
  const start = agents.indexOf(`<!-- ${mark} -->`);
  const code = /```\w+\n([\s\S]*?)```/.exec(agents.slice(start))?.[1];
  if (start < 0 || !code) throw new Error(`NO_BLOCK ${mark}`);
  return code;
}

/** What npm run check says of it that is not fine. */
async function checked(code: string, tests: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "hb-manual-"));
  made.push(dir);
  writeFileSync(join(dir, "judge.js"), code);
  writeFileSync(
    join(dir, "tests.json"),
    typeof tests === "string" ? tests : JSON.stringify(tests),
  );
  const lines: string[] = [];
  await checkCommand({ dir, print: (line: string) => lines.push(line) });
  return lines
    .join("\n")
    .split("\n")
    .filter((line) => /^\s*✗|网站部署了$|不能开放$/.test(line));
}
const deployable = ["可以去网站部署了"];

/** A backend that never answers: asked every 30 seconds for 3 minutes. */
const neverAnswers = (url: string, expected: object) => ({
  name: "一直连不上",
  players: { 小明: { pending: 20 } },
  steps: [
    ...Array.from({ length: 6 }, () => ({
      hook: "onHongbaoEnd",
      fetch: [{ url, error: "unreachable" }],
      expect: { retryAfter: 30 },
    })),
    {
      hook: "onHongbaoEnd",
      fetch: [{ url, error: "unreachable" }],
      expect: expected,
    },
  ],
});

describe("what the Skill and AGENTS.md both say", () => {
  const skill = readFileSync(
    join(kitDir, ".claude/skills/hongbao-judge/SKILL.md"),
    "utf8",
  );
  /** The table between two marks; /help/start is made from it. */
  const table = (text: string, name: string) => {
    const start = text.indexOf(`<!-- ${name}：`);
    const end = text.indexOf(`<!-- ${name}到这里 -->`);
    if (start < 0 || end < 0) throw new Error(`NO_TABLE ${name}`);
    return text.slice(start, end);
  };
  const rowsOf = (name: string) =>
    table(skill, name)
      .split("\n")
      .filter((line) => line.startsWith("|"))
      .slice(2)
      .map((line) =>
        line
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      );
  const headings = [...agents.matchAll(/^#{2,3} (.+)$/gm)].map(
    (match) => match[1],
  );

  it.each([
    ["先想玩法", 2],
    ["红包的一生", 4],
    ["两个真的玩法", 3],
    ["按需要挑能力", 4],
  ])("%s is one table, every row whole", (name, cells) => {
    expect(table(agents, name)).toBe(table(skill, name));
    const rows = rowsOf(name);
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) {
      expect(row, row.join("|")).toHaveLength(cells);
      for (const cell of row) expect(cell, row.join("|")).not.toBe("");
    }
  });

  it("按需要挑能力 names examples there are", () => {
    for (const row of rowsOf("按需要挑能力")) {
      const example = row[3] ?? "";
      if (example === "没有单独的例子") continue;
      const name = /^`([a-z-]+)`$/.exec(example)?.[1];
      expect(name, example).toBeTruthy();
      expect(existsSync(join(kitDir, `examples/${name}/judge.js`))).toBe(true);
    }
  });

  it("按情况读 sends to sections there are", () => {
    const reading = skill.slice(skill.indexOf("## 按情况读"));
    const sections = [...reading.matchAll(/“([^”]+)”/g)].map(
      (match) => match[1],
    );
    expect(sections.length).toBeGreaterThan(20);
    for (const section of sections) expect(headings).toContain(section);
  });

  it("says every hook, in 红包的一生 and in 九个函数", () => {
    const hooks = [
      "onHongbaoOpen",
      "onUserJoin",
      "onUserSubmit",
      "onHongbaoTimer",
      "onUserTimer",
      "onHongbaoRaise",
      "onBackendUserEvent",
      "onBackendEvent",
      "onHongbaoEnd",
    ];
    const start = agents.indexOf("### 九个函数");
    const section = agents.slice(start, agents.indexOf("\n### ", start + 5));
    for (const hook of hooks) {
      expect(table(skill, "红包的一生")).toContain(`\`${hook}\``);
      expect(section).toContain(`| \`${hook}\` |`);
    }
  });
});

describe("the examples of AGENTS.md", () => {
  it("are all of them checked", () => {
    const marks = [...agents.matchAll(/<!-- (例子|模板)：(.+?) -->/g)];
    expect(marks.map(([, , name]) => name).sort()).toEqual(
      [
        "没有后端", // judge-hooks.test.ts
        "有后端", // judge-hooks.test.ts
        "测试 examples/hot-potato", // judge-hooks.test.ts
        "最短的一份",
        "最短的一份的测试",
        "两人一桌",
        "藏一颗炸弹",
        "提交时问后端",
        "到时间取总账",
        "发红包的人部署的服务",
        "验凭证",
        "每人三次",
      ].sort(),
    );
  });

  it("最短的一份", async () => {
    expect(
      await checked(block("例子：最短的一份"), block("例子：最短的一份的测试")),
    ).toEqual(deployable);
  });

  it("两人一桌", async () => {
    const steps = [
      {
        who: "小明",
        input: "坐下",
        expect: { player: { message: "等另一个人" } },
      },
      {
        who: "小明",
        input: "坐下",
        expect: { player: { message: "还在等另一个人" } },
      },
      {
        who: "小红",
        input: "坐下",
        expect: {
          player: { settled: 30 },
          people: { 小明: { settled: 30, message: "开桌了" } },
        },
      },
      { who: "小刚", input: "坐下", expect: { state: { waiting: 10003 } } },
    ];
    expect(
      await checked(block("例子：两人一桌"), {
        tests: [{ name: "坐下", steps }],
      }),
    ).toEqual(deployable);
  });

  it("藏一颗炸弹", async () => {
    const play = (bomb: number) => ({
      name: `炸弹是 ${bomb}`,
      state: { bomb, low: 1, high: 100 },
      steps: [
        {
          who: "小明",
          input: "0",
          expect: { player: { message: "要猜 1–100 的整数" } },
        },
        {
          who: "小明",
          input: "50",
          expect: {
            view: { summary: "安全区间 1–49", data: { low: 1, high: 49 } },
          },
        },
        {
          who: "小红",
          input: String(bomb),
          expect: { player: { settled: 10000 }, end: true },
        },
      ],
    });
    expect(
      await checked(block("例子：藏一颗炸弹"), {
        tests: [
          play(7),
          {
            name: "开放",
            open: true,
            expectOpen: {
              view: { summary: "安全区间 1–100", data: { low: 1, high: 100 } },
            },
            who: "小明",
            input: "50",
            expect: {},
          },
        ],
      }),
    ).toEqual(deployable);
  });

  it("提交时问后端", async () => {
    const url = "https://api.example.com/hongbao/check";
    const ask = (name: string, fetch: object, player: object) => ({
      name,
      who: "小明",
      input: "flag",
      fetch: [{ url, method: "POST", ...fetch }],
      expect: { player },
    });
    const busy = { add: 0, message: "服务器忙，稍后再试" };
    expect(
      await checked(block("例子：提交时问后端"), {
        tests: [
          ask(
            "对",
            { json: { right: true, amount: 100, say: "对" } },
            { settled: 100, message: "对" },
          ),
          ask(
            "不对",
            { json: { right: false, say: "不对" } },
            { settled: null },
          ),
          ask("超时", { error: "timeout" }, busy),
          ask("出错", { status: 500 }, busy),
        ],
      }),
    ).toEqual(deployable);
  });

  it("到时间取总账", async () => {
    const url = "https://game.example.com/ledger";
    const ends = { openedAt: OPENED, endsAt: OPENED + DAY };
    const players = { 小明: {}, 小红: {} };
    const ledger = { json: { done: true, scores: { 10001: 300 } } };
    const told = {
      小明: { add: 300, message: "打完了，奖金给你了" },
      小红: { add: 0, message: "打完了，这次没有得分" },
    };
    const at = OPENED + DAY - 180 * 60_000;
    const end = (fetch: object, expect: object) => ({
      hook: "onHongbaoEnd",
      fetch: [{ url, ...fetch }],
      expect,
    });
    expect(
      await checked(block("例子：到时间取总账"), {
        tests: [
          {
            name: "连不上，5 分钟后再来就取到了",
            hongbao: ends,
            players,
            timer: at,
            steps: [
              {
                hook: "onHongbaoTimer",
                fetch: [{ url, error: "timeout" }],
                expect: { timer: at + 5 * 60_000 },
              },
              {
                hook: "onHongbaoTimer",
                fetch: [{ url, ...ledger }],
                expect: { people: told, end: true },
              },
            ],
          },
          {
            name: "参加",
            hook: "onUserJoin",
            who: "小明",
            expect: { player: { message: "参加了" } },
          },
          { name: "结束", players, ...end(ledger, { people: told }) },
          {
            name: "结束时超时",
            players,
            ...end({ error: "timeout" }, { retryAfter: 30 }),
          },
          {
            name: "结束时出错",
            players,
            ...end({ status: 500 }, { retryAfter: 30 }),
          },
          neverAnswers(url, {
            people: { 小明: { settled: 20, message: "连不上游戏，没能结算" } },
            view: { summary: "连不上游戏，没能结算" },
          }),
        ],
      }),
    ).toEqual(deployable);
  });

  it("发红包的人部署的服务", async () => {
    const params = { server: "https://photo.example.com/" };
    const url = "https://photo.example.com/api/results/a1?user=10001";
    const ask = (name: string, fetch: object, player: object) => ({
      name,
      who: "小明",
      input: "a1",
      fetch: [{ url, ...fetch }],
      expect: { player },
    });
    expect(
      await checked(block("例子：发红包的人部署的服务"), {
        params,
        tests: [
          ask("过了", { json: { found: true, score: 80 } }, { settled: 100 }),
          ask(
            "没过",
            { json: { found: true, score: 10 } },
            { settled: null, state: { used: ["a1"] } },
          ),
          ask("没找到", { json: { found: false } }, { settled: null }),
          ask(
            "超时",
            { error: "timeout" },
            { message: "服务连不上，稍后再试" },
          ),
          {
            name: "交过了",
            players: { 小明: { state: { used: ["a1"] } } },
            who: "小明",
            input: "a1",
            expect: { player: { message: "这个结果已经交过了" } },
          },
        ],
      }),
    ).toEqual(deployable);
  });

  it("验凭证，和服务签的对得上", async () => {
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const pair = (await crypto.subtle.generateKey(algorithm, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const secret = await crypto.subtle.exportKey("jwk", pair.privateKey);
    // The service's half is the block before it.
    const service =
      /```js\n(export async function signVoucher[\s\S]*?)```/.exec(agents)?.[1];
    if (!service) throw new Error("NO_SERVICE");
    const { signVoucher } = (await import(
      /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(service)}`
    )) as {
      signVoucher: (voucher: object, key: JsonWebKey) => Promise<string>;
    };
    const voucher = (id: number, amount: number, openedAt = OPENED) =>
      signVoucher({ openedAt, id, amount, kid: "k1" }, secret);
    const code = block("例子：验凭证").replace(
      'x: "…", y: "…"',
      `x: "${secret.x}", y: "${secret.y}"`,
    );
    const mine = await voucher(10001, 320);
    const hongbao = { openedAt: OPENED, total: 1000 };
    const players = { 小明: {}, 小红: { pending: 0 } };
    const submit = (name: string, input: string, player: object) => ({
      name,
      hongbao,
      players,
      who: "小明",
      input,
      expect: { player },
    });
    const url = "https://game.example.com/api/settle";
    const end = (name: string, fetch: object, expect: object) => ({
      name,
      hongbao,
      players,
      hook: "onHongbaoEnd",
      fetch: [{ url, ...fetch }],
      expect,
    });
    expect(
      await checked(code, {
        tests: [
          { name: "参加", hook: "onUserJoin", who: "小明", expect: {} },
          submit("领取", mine, { settled: 320, announce: "领走了 3.20" }),
          submit("不是凭证", "你好", {
            settled: null,
            message: "请在游戏里领取：打开网页，点“领取”",
          }),
          submit("别人的", await voucher(10002, 320), {
            message: "这张凭证不是你的",
          }),
          submit("别的红包的", await voucher(10001, 320, OPENED + 1), {
            message: "这张凭证不是这个红包的",
          }),
          submit("改过金额", mine.replace(".320.", ".900."), {
            message: "凭证核对不上，请回游戏重新领取",
          }),
          submit("钥匙不认识", mine.replace(".k1.", ".k9."), {
            message: "这张凭证的钥匙已经停用，请回游戏重新领取",
          }),
          submit("比奖池多", await voucher(10001, 5000), {
            settled: 1000,
            message: "领取 10.00（奖池只剩这么多）",
          }),
          {
            name: "服务替他交",
            hongbao,
            players,
            hook: "onBackendUserEvent",
            who: "小明",
            input: mine,
            expect: { player: { settled: 320 } },
          },
          end(
            "结清",
            { json: { done: true, scores: { 10001: 300, 10009: 5 } } },
            {
              people: {
                小明: { settled: 300 },
                小红: { settled: 0, message: "没有要结算的" },
              },
            },
          ),
          end("超时", { error: "timeout" }, { retryAfter: 30 }),
          end("出错", { status: 500 }, { retryAfter: 30 }),
          neverAnswers(url, {
            people: {
              小明: { settled: 20, message: "一直连不上游戏，没领的没能结算" },
            },
          }),
        ],
      }),
    ).toEqual(deployable);
  });

  it("每人三次", async () => {
    const steps = [1, 2, 3].map((n) => ({
      who: "小明",
      input: "刮",
      expect: {
        player: {
          ...(n < 3 ? { settled: null } : {}),
          view: { summary: `还剩 ${3 - n} 次机会` },
        },
        end: false,
      },
    }));
    expect(
      await checked(block("例子：每人三次"), {
        tests: [{ name: "刮", steps }],
      }),
    ).toEqual(deployable);
  });
});

describe("the examples of /help/code", () => {
  it.each(Object.entries(manualExamples))("%s is AGENTS.md's", (name, code) => {
    const typed = block(`例子：${name}`).replace(
      /^\/\*\* @type .*\*\/\n/gm,
      "",
    );
    expect(`${code}\n`).toBe(typed);
  });

  it("猜多数", async () => {
    const params = {
      rounds: [{ question: "先吃甜的" }, { question: "先吃咸的" }],
    };
    const pick = (who: string, input: string) => ({ who, input, expect: {} });
    const join = (who: string) => ({ hook: "onUserJoin", who, expect: {} });
    const won = (end: string) => ({
      message: `你选对了，加 0.50。${end}。上回合 A 2 人，B 1 人`,
      notify: true,
    });
    expect(
      await checked(ROUNDS_EXAMPLE, {
        params,
        tests: [
          {
            name: "两回合",
            open: true,
            expectOpen: { notices: 2, reveal: { rounds: 1 } },
            steps: [
              join("小明"),
              join("小红"),
              join("小刚"),
              { who: "小明", input: "C", expect: { player: { state: null } } },
              pick("小明", "A"),
              pick("小红", "A"),
              pick("小刚", "B"),
              {
                hook: "onHongbaoTimer",
                expect: {
                  notices: 1,
                  reveal: { rounds: 2 },
                  people: {
                    小明: {
                      pending: 50,
                      ...won("第 2 回合 12:20 前选：先吃咸的"),
                    },
                    小刚: { pending: 0, notify: true },
                  },
                },
              },
              pick("小明", "A"),
              pick("小红", "A"),
              pick("小刚", "B"),
              {
                hook: "onHongbaoTimer",
                expect: {
                  end: true,
                  people: { 小红: { settled: 100, ...won("红包结束了") } },
                },
              },
            ],
          },
          {
            name: "没人来",
            open: true,
            hook: "onHongbaoTimer",
            expect: { reveal: { rounds: 2 }, end: false },
          },
          {
            name: "奖池不够每人 0.50",
            hongbao: { total: 60 },
            open: true,
            steps: [
              join("小明"),
              join("小红"),
              pick("小明", "A"),
              pick("小红", "A"),
              {
                hook: "onHongbaoTimer",
                expect: { end: true, people: { 小明: { settled: 30 } } },
              },
            ],
          },
          {
            name: "下一回合来不及在截止以前揭晓",
            hongbao: { endsAt: "2026-10-24T12:20:00+08:00" },
            open: true,
            steps: [
              join("小明"),
              pick("小明", "A"),
              {
                hook: "onHongbaoTimer",
                expect: {
                  end: true,
                  people: {
                    小明: {
                      settled: 50,
                      messageIncludes: "红包结束了",
                      notify: true,
                    },
                  },
                },
              },
            ],
          },
          {
            name: "满 500 人就不再收",
            state: { round: 1, people: 500 },
            hook: "onUserJoin",
            who: "小明",
            expect: { refuse: "人满了" },
          },
        ],
      }),
    ).toEqual(deployable);
  });

  it("签到", async () => {
    const join = (who: string) => ({ hook: "onUserJoin", who, expect: {} });
    expect(
      await checked(END_EXAMPLE, {
        tests: [
          {
            name: "三个人平分",
            steps: [
              join("小明"),
              join("小红"),
              join("小刚"),
              {
                hook: "onHongbaoEnd",
                expect: {
                  people: { 小明: { settled: 3333, message: "3 个人平分" } },
                },
              },
            ],
          },
          { name: "没有人来", hook: "onHongbaoEnd", expect: {} },
        ],
      }),
    ).toEqual(deployable);
  });

  it("猜数字", async () => {
    const say = (input: string, player: object) => ({
      who: "小明",
      input,
      expect: { player },
    });
    expect(
      await checked(PARAMS_EXAMPLE, {
        params: { answer: 42, tries: 2 },
        tests: [
          {
            name: "猜中",
            steps: [
              say("半", { message: "要猜 1–100 的整数" }),
              say("10", { message: "小了", settled: null }),
              say("42", { settled: 2000, message: "猜中了" }),
            ],
          },
          {
            name: "次数用完",
            steps: [
              say("50", { message: "大了" }),
              say("41", { settled: 0, message: "小了，次数用完了" }),
            ],
          },
        ],
      }),
    ).toEqual(deployable);
  });
});
