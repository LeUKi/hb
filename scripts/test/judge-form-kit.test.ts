import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  checkCommand,
  paramsFromPage,
  shotCommand,
  startForm,
  startPage,
  valuesForPage,
} from "../../kit/cli/index.mjs";
import type { ParamDeclaration } from "../../kit/judge";
import { LDC_UNIT } from "../../packages/contracts/src/amount";

// 用网页填参数 (docs/judge-wake-design.md §7.2) in the kit: what npm run
// check says of a `form`, and npm run page -- --form, the step where a
// sender fills the params on it.

const root = join(import.meta.dirname, "../..");
const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function kit(files: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "hb-form-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(
      join(dir, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return dir;
}

const HOUR = 3_600_000;
const PAGE = "https://game.example.com/form";

/** A judge with rounds, a difficulty that sets another param, and an 地址. */
const ROUNDS = `
export const form = { page: "${PAGE}", plain: true };
export const params = [
  { key: "level", label: "难度", type: "choice", default: "easy", options: [
    { value: "easy", label: "简单", set: { max: 50 } },
    { value: "hard", label: "难", set: { max: 500 } },
  ] },
  { key: "max", label: "最大", type: "integer", min: 2, max: 1000 },
  { key: "rounds", label: "回合", type: "table", minRows: 1, maxRows: 5, columns: [
    { key: "at", label: "揭晓时间", type: "time" },
    { key: "question", label: "题目", type: "text" },
  ] },
  { key: "server", label: "服务地址", type: "url" },
];
export function check({ rounds }, { endsAt }) {
  return rounds.at(-1).at < endsAt
    ? []
    : [{ key: "rounds", message: "最后一回合要早于红包截止" }];
}
export function judge() { return { message: "收到" }; }
`;
const NOW = Date.UTC(2026, 9, 24, 4);
const SAMPLE = {
  level: "hard",
  max: 300,
  rounds: [{ at: NOW + HOUR, question: "第一题" }],
  server: "https://mine.example.com/",
};
const HTML = `<!doctype html>
<script src="https://hb.lafi.sh/sdk/v1.js"></script>
<p>填参数</p>
`;

async function check(judge: string, params?: Record<string, unknown>) {
  const lines: string[] = [];
  const dir = kit({
    "judge.js": judge,
    "tests.json": {
      ...(params && { params }),
      tests: [{ name: "一条", input: "x", expect: { message: "收到" } }],
    },
  });
  const { exitCode } = await checkCommand({
    dir,
    print: (line) => lines.push(line),
  });
  return { exitCode, lines };
}

describe("npm run check", () => {
  it("says the page a sender fills the params on; a plain from before is no error, and may go", async () => {
    const old = await check(ROUNDS, SAMPLE);
    expect(old.lines).toContain(`✓ 用网页填参数：${PAGE}`);
    expect(old.lines).toContain(
      "提醒：form.plain 不起作用了：有网页就只用网页填，可以删掉",
    );
    expect(old.lines.at(-1)).toBe("可以去网站部署了");
    const now = await check(ROUNDS.replace(", plain: true", ""), SAMPLE);
    expect(now.lines).toContain(`✓ 用网页填参数：${PAGE}`);
    expect(now.lines.join("\n")).not.toContain("form.plain");
    expect(now.exitCode).toBe(0);
  }, 40_000);

  it("reminds of too many params only without such a page", async () => {
    const many = (form: string) =>
      `${form}
export const params = Array.from({ length: 8 }, (_, index) => ({ key: "p" + index, label: "第 " + index, type: "integer", default: 1 }));
export function judge() { return { message: "收到" }; }`;
    const said = ({ lines }: { lines: string[] }) =>
      lines.some((line) => line.includes("参数有 8 项"));
    expect(said(await check(many("")))).toBe(true);
    expect(
      said(await check(many(`export const form = { page: "${PAGE}" };`))),
    ).toBe(false);
  }, 40_000);

  // The words are the site's: kit/runtime/params.mjs reads both.
  it.each([
    ["{ page: 1 }", /^ {2}form\.page/],
    ['{ page: "http://game.example.com/form" }', /^ {2}form\.page/],
    ['{ page: { param: "server" } }', /form\.page：要写死网址，不能用地址参数/],
    [`{ page: "${PAGE}", plain: "yes" }`, /form\.plain 要是 true 或 false/],
    [`{ page: "${PAGE}", height: 1 }`, /form 里不认识 height/],
  ])(
    "does not let %s be deployed",
    async (form, said) => {
      const { exitCode, lines } = await check(
        ROUNDS.replace(/(?<=export const form = ).*(?=;)/, form),
        SAMPLE,
      );
      expect(lines).toContain("✗ 参数声明写得不对");
      expect(lines.some((line) => said.test(line))).toBe(true);
      expect(lines.at(-1)).toBe("还不能开放");
      expect(exitCode).toBe(1);
    },
    40_000,
  );
});

/** startForm on `files`, and its API as cli/page/form.html calls it. */
async function start(
  files: Record<string, unknown>,
  options: { local?: string } = {},
) {
  const said: string[] = [];
  const step = await startForm({
    root: kit(files),
    port: 0,
    ...options,
    print: (line) => said.push(line),
  });
  const api = async (path: string, body?: unknown) => {
    const response = await fetch(
      `${step.hostUrl}${path}`,
      body === undefined ? {} : { method: "POST", body: JSON.stringify(body) },
    );
    return { status: response.status, ...(await response.json()) };
  };
  return { ...step, said, api };
}

/** What npm run page says once it is up, in a process of its own. */
function firstWords(dir: string, ...args: string[]) {
  const child = spawn(
    process.execPath,
    [join(root, "kit/cli/page.mjs"), dir, "--port", "0", ...args],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  return new Promise<string>((resolve, reject) => {
    let said = "";
    child.stdout.on("data", (data: Buffer) => {
      said += data;
      if (said.includes("Ctrl+C")) child.kill();
    });
    child.on("error", reject);
    child.on("close", () => resolve(said));
  });
}

describe("npm run page -- --form", () => {
  it("starts from the simulate.json of a judge.js written with hooks", async () => {
    const step = await start({
      "judge.js": ROUNDS.replace(
        /export function judge.*/,
        "export function onUserJoin() { return {}; }",
      ),
      "simulate.json": {
        now: NOW,
        hongbao: { title: "猜一猜", total: 2000 },
        params: SAMPLE,
        steps: [{ hook: "onUserJoin", who: "小明" }],
      },
      "page/form.html": HTML,
    });
    try {
      expect(step.from).toBe("simulate.json");
      expect((await step.api("/api/form")).page).toMatchObject({
        values: { level: "hard", max: 300 },
      });
    } finally {
      await step.close();
    }
  });

  it("gives the page what hb.form() does on the site, and takes what hb.setParams() may set", async () => {
    const step = await start({
      "judge.js": ROUNDS,
      "simulate.json": {
        now: NOW,
        hongbao: { title: "猜一猜", total: 2000 },
        params: SAMPLE,
        submissions: [{ who: "小明", input: "1" }],
      },
      "page/form.html": HTML,
    });
    try {
      expect(step).toMatchObject({
        file: "form.html",
        served: null,
        from: "simulate.json",
      });
      // The step on one address, the page on another, its SDK pointed here.
      expect(new URL(step.hostUrl).origin).not.toBe(
        new URL(step.pageUrl).origin,
      );
      const page = await (await fetch(`${step.pageUrl}/form.html`)).text();
      expect(page).toContain(`<script src="${step.hostUrl}/sdk/v1.js">`);
      expect(await (await fetch(`${step.hostUrl}/sdk/v1.js`)).text()).toBe(
        readFileSync(join(root, "kit/cli/page/sdk-v1.js"), "utf8"),
      );

      const first = await step.api("/api/form");
      const [round] = first.page.values.rounds;
      // simulate.json's day played as today: still an hour ahead, to the minute.
      expect(Math.abs(round.at - Date.now() - HOUR)).toBeLessThan(120_000);
      expect(round.at % 60_000).toBe(0);
      expect(first.page).toEqual({
        // The 地址 is the site's to ask, and no one's to tell the page.
        values: {
          level: "hard",
          max: 300,
          rounds: [{ at: round.at, question: "第一题" }],
        },
        problems: [],
        hongbao: {
          title: "猜一猜",
          total: 2000,
          unit: "LDC",
          step: "0.01",
          opensAt: null,
          endsAt: expect.any(Number),
        },
        version: 0,
        theme: "light",
      });

      // Set, with what the choice sets besides.
      const set = await step.api("/api/params", {
        by: "page",
        params: { level: "easy" },
      });
      expect(set).toMatchObject({ status: 200, follows: true });
      expect(set.page.values).toMatchObject({ level: "easy", max: 50 });
      expect(step.said).toEqual(["网页填了 level：没有要改的"]);

      // Kept though wrong, and said by the declarations' rules…
      const empty = await step.api("/api/params", {
        by: "page",
        params: { rounds: [] },
      });
      expect(empty.checked).toBe(false);
      expect(empty.page.values.rounds).toEqual([]);
      expect(empty.page.problems).toEqual([
        { key: "rounds", message: expect.any(String) },
      ]);
      // …and, once those are kept, by check().
      const late = await step.api("/api/params", {
        by: "page",
        params: { rounds: [{ at: Date.now() + 99 * HOUR, question: "" }] },
      });
      const question = late.page.problems;
      expect(question).toEqual([
        { key: "rounds", message: expect.stringContaining("题目") },
      ]);
      const checked = await step.api("/api/params", {
        by: "page",
        params: { rounds: [{ at: Date.now() + 99 * HOUR, question: "二" }] },
      });
      expect(checked).toMatchObject({
        checked: true,
        page: {
          problems: [{ key: "rounds", message: "最后一回合要早于红包截止" }],
        },
      });
      // The deadline chosen elsewhere in the form: check() again.
      const later = await step.api("/api/hongbao", {
        endsAt: Date.now() + 200 * HOUR,
      });
      expect(later.page.problems).toEqual([]);

      // Refused whole, nothing of it kept.
      for (const [params, error] of [
        [{ max: 7, nope: 1 }, "这个判定器没有 nope 这个参数"],
        [
          { max: 7, server: "https://evil.example.com/" },
          "服务地址是地址，只能在红包站上填",
        ],
        [{ max: 7, level: "x".repeat(17_000) }, "一次最多 16 KB"],
        [[7], "要写成 { 参数的 key: 值 }"],
      ])
        expect(await step.api("/api/params", { by: "page", params })).toEqual({
          status: 400,
          error,
        });
      expect((await step.api("/api/form")).page.values.max).toBe(50);

      // 从默认值开始: the choice's set besides, and the
      // 地址 not filled said beside the page, not to it.
      const anew = await step.api("/api/start", { from: "defaults" });
      expect(anew.page.values).toEqual({ level: "easy", max: 50, rounds: [] });
      expect(anew.site).toEqual([
        { key: "server", message: expect.any(String) },
      ]);
      expect(
        anew.page.problems.some(({ key }: { key: string }) => key === "server"),
      ).toBe(false);
    } finally {
      await step.close();
    }
  }, 40_000);

  it("starts from tests.json's params, else from the defaults, on page/form/ too", async () => {
    for (const [tests, from, max] of [
      [{ params: SAMPLE, tests: [] }, "tests.json", 300],
      [{ tests: [] }, null, 50],
    ] as const) {
      const step = await start({
        "judge.js": ROUNDS,
        "tests.json": tests,
        "page/form/index.html": HTML,
      });
      try {
        expect(step).toMatchObject({ from, file: "form/index.html" });
        expect((await step.api("/api/form")).page.values.max).toBe(max);
        expect((await fetch(`${step.pageUrl}/form/`)).status).toBe(200);
      } finally {
        await step.close();
      }
    }
  }, 40_000);

  it("--local: the page of a service on this computer, at form's own path", async () => {
    const service = createServer((request, response) =>
      response
        .writeHead(request.url === "/form" ? 200 : 404, {
          "content-type": "text/html; charset=utf-8",
        })
        .end(HTML),
    );
    await new Promise<void>((done) => {
      service.listen(0, "127.0.0.1", done);
    });
    const local = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
    try {
      const step = await start({ "judge.js": ROUNDS }, { local });
      try {
        expect(step).toMatchObject({ file: null, served: `${local}/form` });
        const page = await fetch(`${step.pageUrl}/form`);
        expect(await page.text()).toContain(`${step.hostUrl}/sdk/v1.js`);
      } finally {
        await step.close();
      }
    } finally {
      service.close();
    }
  }, 40_000);

  it("says what is missing: form, its page, or what is wrong with it", async () => {
    const page = { "page/form.html": HTML };
    const without = ROUNDS.replace(/export const form.*\n/, "");
    await expect(start({ "judge.js": without, ...page })).rejects.toThrow(
      "judge.js 没有写 form",
    );
    await expect(start({ "judge.js": ROUNDS })).rejects.toThrow(
      "找不到 page/form.html",
    );
    await expect(
      start({ "judge.js": ROUNDS.replace("https:", "http:"), ...page }),
    ).rejects.toThrow("form.page");
  }, 40_000);

  it("npm run page without --form is the 红包 as ever, and says there is a form page", async () => {
    const dir = kit({
      "judge.js": ROUNDS,
      "simulate.json": {
        now: NOW,
        params: SAMPLE,
        submissions: [{ who: "小明", input: "1" }],
      },
      "page/index.html": HTML,
    });
    const page = await startPage({ root: dir, port: 0, print: () => {} });
    try {
      expect(page.form).toEqual({ page: PAGE, plain: true });
      const state = await (await fetch(`${page.hostUrl}/api/state`)).json();
      expect(state.hongbao.status).toBe("active");
    } finally {
      await page.close();
    }
    // As an author runs it, with the form step beside it.
    expect(await firstWords(dir)).toContain(
      `填参数的网页（${PAGE}）：加 --form 打开发红包时填参数的那一步`,
    );
    writeFileSync(join(dir, "page/form.html"), HTML);
    expect(
      (await firstWords(dir, "--form")).replaceAll(/:\d+/g, ":…"),
    ).toBe(`模拟器（用网页填参数）：http://127.0.0.1:…
网页：${dir}/page/form.html（从 http://localhost:… 打开）
参数从 simulate.json 的 params 开始，时间挪到了今天
改了网页刷新就行；改了 judge.js 要 Ctrl+C 再运行一次
`);
  }, 40_000);
});

/** One of each type a page may be given, and the two it may not. */
const EACH: ParamDeclaration[] = [
  {
    key: "level",
    label: "难度",
    type: "choice",
    options: [
      { value: "easy", label: "简单", set: { max: 50, name: "易" } },
      { value: "hard", label: "难" },
    ],
  },
  { key: "max", label: "最大", type: "integer" },
  { key: "name", label: "名字", type: "text" },
  { key: "each", label: "每人", type: "money" },
  { key: "at", label: "开始", type: "time" },
  { key: "open", label: "公开", type: "switch" },
  { key: "words", label: "词", type: "list" },
  {
    key: "rounds",
    label: "回合",
    type: "table",
    columns: [
      { key: "at", label: "时间", type: "time" },
      { key: "prize", label: "奖金", type: "money" },
      { key: "question", label: "题目", type: "text" },
    ],
  },
  { key: "server", label: "服务", type: "url" },
  { key: "ai", label: "AI", type: "key", to: "https://ai.example.com/" },
];
const HELD = {
  level: "hard",
  max: 9,
  rounds: [{ at: 60_000, prize: "abc", old: 1 }],
  server: "https://mine.example.com/",
};
const GIVEN: [unknown, object][] = [
  [{ level: "easy" }, { values: { level: "easy", max: 50, name: "易" } }],
  // Set along with it: the page's own word goes before the choice's.
  [
    { level: "easy", max: 7 },
    { values: { level: "easy", max: 7, name: "易" }, follows: true },
  ],
  [
    { level: "easy", max: 7, name: "x" },
    { values: { level: "easy", max: 7, name: "x" }, follows: false },
  ],
  // The same choice again changes nothing.
  [{ level: "hard" }, { values: { level: "hard" }, follows: false }],
  [{ max: "12" }, { values: { max: 12 } }],
  [{ max: " " }, { values: { max: null } }],
  // Not right, but a value: the rules say what is wrong with it.
  [{ max: "1.5" }, { values: { max: "1.5" } }],
  [{ max: 1.5 }, { problem: "最大要写整数" }],
  [{ name: null }, { values: { name: null } }],
  [{ name: 1 }, { problem: "名字要写文字" }],
  [{ each: 150 }, { values: { each: 150 } }],
  // A box's text: in LDC on the site, a hundred times what 150 is here.
  [
    { each: "1.5" },
    { problem: "每人是金额，要写数字，不能写文字：多少个 0.01 LDC" },
  ],
  [
    { each: "1,234.50" },
    { problem: "每人是金额，要写数字，不能写文字：多少个 0.01 LDC" },
  ],
  // Text that is no amount, given back as it was.
  [{ each: "1,5" }, { values: { each: "1,5" } }],
  [{ each: "01" }, { values: { each: "01" } }],
  [{ each: "0" }, { values: { each: "0" } }],
  [{ each: "1.555" }, { values: { each: "1.555" } }],
  [{ each: 1.5 }, { problem: "每人是金额，要写整数：多少个 0.01 LDC" }],
  [{ each: Number.MAX_SAFE_INTEGER }, { values: { each: 2 ** 53 - 1 } }],
  [{ at: NOW + 90_001 }, { values: { at: NOW + 60_000 } }],
  // Its field cannot show these.
  [{ at: Number.MAX_SAFE_INTEGER }, { problem: "开始要在 2000–2100 年之间" }],
  [{ at: 1_793_000_000 }, { problem: "开始要在 2000–2100 年之间" }],
  [{ at: "2026-10-24" }, { problem: "开始是时间，要写毫秒数" }],
  [{ open: null }, { values: { open: false } }],
  [{ open: "yes" }, { problem: "公开是开关，要写 true 或 false" }],
  [{ words: ["一", null] }, { values: { words: ["一", ""] } }],
  [{ words: null }, { values: { words: [] } }],
  [{ words: "一" }, { problem: "词要写成数组" }],
  [{ words: [1] }, { problem: "词的每一项都要写文字" }],
  [
    { rounds: [{ at: NOW + 1_000, prize: 200 }] },
    { values: { rounds: [{ at: NOW, prize: 200, question: null }] } },
  ],
  [
    { rounds: [{ prize: "2" }] },
    {
      problem: "回合第 1 行的奖金是金额，要写数字，不能写文字：多少个 0.01 LDC",
    },
  ],
  [{ rounds: [{ nope: 1 }] }, { problem: "回合第 1 行没有 nope 这一列" }],
  [{ rounds: [{}, 1] }, { problem: "回合第 2 行要写成 { 列的 key: 值 }" }],
  [{ rounds: [{ question: 1 }] }, { problem: "回合第 1 行的题目要写文字" }],
  [{ nope: 1 }, { problem: "这个判定器没有 nope 这个参数" }],
  [{ ai: "sk-1" }, { problem: "AI是密钥，只能在红包站上填" }],
  [{ server: "x" }, { problem: "服务是地址，只能在红包站上填" }],
  [null, { problem: "要写成 { 参数的 key: 值 }" }],
];

describe("what a page is given and may set", () => {
  it("never the 密钥 or an 地址, and null where nothing is filled", () => {
    expect(valuesForPage(EACH, HELD)).toEqual({
      level: "hard",
      max: 9,
      name: null,
      each: null,
      at: null,
      open: null,
      words: null,
      rounds: [{ at: 60_000, prize: "abc", question: null }],
    });
  });

  it.each(GIVEN)("hb.setParams(%j)", (given, made) => {
    expect(
      paramsFromPage(EACH, HELD, given, { unit: "LDC", step: "0.01" }),
    ).toMatchObject(made);
  });

  it("counts a 三方积分's amounts in its 最小单位", () => {
    const units = { unit: "分", step: "0.5" };
    for (const [each, made] of [
      [3, { values: { each: 3 } }],
      ["1.5", { problem: expect.stringContaining("多少个 0.5 分") }],
      ["1.2", { values: { each: "1.2" } }],
      ["1.50", { values: { each: "1.50" } }],
      [Number.MAX_SAFE_INTEGER, { problem: "每人太大了" }],
    ])
      expect(paramsFromPage(EACH, HELD, { each }, units)).toMatchObject(
        made as object,
      );
  });

  // The site's own (page-params.ts) and the simulator's are written twice:
  // one in the web's TypeScript, one in the kit's plain modules.
  const site = join(
    root,
    "apps/web/src/components/hongbao-form/page-params.ts",
  );
  it.skipIf(!existsSync(site))("is as the site has it", async () => {
    // What only draws its fields reaches the whole app, and a window.
    for (const drawn of ["fields.tsx", "../judges/judge-bits.tsx"])
      vi.doMock(join(site, "..", drawn), () => ({
        counter: null,
        addressLabel: null,
        ParamTags: null,
      }));
    const theirs = await import(site);
    expect(theirs.valuesForPage(EACH, HELD)).toEqual(valuesForPage(EACH, HELD));
    for (const [given] of GIVEN)
      expect(theirs.paramsFromPage(EACH, HELD, given, LDC_UNIT)).toEqual(
        paramsFromPage(EACH, HELD, given, { unit: "LDC", step: "0.01" }),
      );
    for (const each of ["1.5", "1.2", "1.50", "2", "0.5", 3, 2 ** 53 - 1])
      expect(
        theirs.paramsFromPage(EACH, HELD, { each }, { unit: "分", step: 50 }),
      ).toEqual(
        paramsFromPage(EACH, HELD, { each }, { unit: "分", step: "0.5" }),
      );
  });
});

describe("AGENTS.md's form page", () => {
  const agents = readFileSync(join(root, "kit/AGENTS.md"), "utf8");
  const html = agents.match(
    /```html\n(<!doctype html>\n(?:(?!```)[\s\S])*hb\.setParams\((?:(?!```)[\s\S])*)```/,
  )?.[1];

  // Until the SDK has hb.form(), no page reaches it.
  const sdk = readFileSync(join(root, "kit/cli/page/sdk-v1.js"), "utf8");
  it.skipIf(!sdk.includes("setParams"))(
    "npm run page -- --form --shot: opens, wide and on a phone, with nothing wrong",
    async () => {
      expect(html).toBeDefined();
      const dir = kit({
        "judge.js": ROUNDS,
        "simulate.json": {
          now: NOW,
          params: SAMPLE,
          submissions: [{ who: "小明", input: "1" }],
        },
        "page/form.html": html,
      });
      const lines: string[] = [];
      let answer: { exitCode: number };
      try {
        answer = await shotCommand({
          root: dir,
          out: join(dir, "shots"),
          form: true,
          play: false,
          live: false,
          print: (line) => lines.push(line),
        });
      } catch (error) {
        // No browser here: nothing to shoot with.
        if (String(error).includes("没找到浏览器")) return;
        throw error;
      }
      expect(lines.filter((line) => line.startsWith("✗"))).toEqual([]);
      expect(answer.exitCode).toBe(0);
      for (const file of ["form.png", "form-phone.png"])
        expect(
          readFileSync(join(dir, "shots", file))
            .subarray(1, 4)
            .toString(),
        ).toBe("PNG");
    },
    120_000,
  );
});
