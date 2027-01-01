// 本机：把开发钥匙（secrets/dev.jwk，没有就生成）的公钥写进 judge.js，
// 用它签好 tests.json 和 simulate.json 里的凭证。服务启动时会换成服务器那把钥匙重签（judge-bundle.ts）。
// 运行：bun run sign
import { join } from "node:path";
import { gameOf } from "./judge-bundle";
import { keyFile, newVoucherKey, publicOf, Signer } from "./voucher";

const root = new URL("..", import.meta.url).pathname;
const jwk = await keyFile(join(root, "secrets/dev.jwk"), newVoucherKey);
const signer = new Signer(jwk);
const pub = publicOf(jwk);

const jsFile = join(root, "judge.js");
const src = await Bun.file(jsFile).text();
await Bun.write(
  jsFile,
  src.replace(
    /const PUBLIC_KEYS = \{[\s\S]*?\n\};/,
    `const PUBLIC_KEYS = {\n  ${signer.kid}: {\n    kty: "EC",\n    crv: "P-256",\n    x: "${pub.x}",\n    y: "${pub.y}",\n  },\n};`,
  ),
);

// 测试里的开放时间：开发包默认的（第一步 2026-10-24 12:00 北京时间的前一小时）
const OPENED = Date.parse("2026-10-24T03:00:00Z");
/** 一张凭证。测试里的人按第一次出现从 10001 排：小明、小红、小李 */
const v = (id: number, amount: number, openedAt = OPENED) =>
  signer.sign({ openedAt, id, amount });
const good = await v(10001, 60);

const params = { level: "normal", rounds: 3, prize: 30 };
const url = `${gameOf(src)}/api/result`;
const join1 = { hook: "onUserJoin", who: "小明", expect: {} };
const join2 = { hook: "onUserJoin", who: "小红", expect: {} };
const join3 = { hook: "onUserJoin", who: "小李", expect: {} };
/** 参加过的小明交一张，不该结算的 */
const refused = (name: string, input: string, message: string, more = {}) => ({
  name,
  ...more,
  players: { 小明: {} },
  who: "小明",
  input,
  expect: { player: { add: 0, settled: null, message } },
});
/** 结束时问服务一次 */
const end = (fetch: object, expect: object, at?: string) => ({
  hook: "onHongbaoEnd",
  ...(at ? { at } : {}),
  fetch: [{ url, ...fetch }],
  expect,
});
const totals = (by: Record<string, unknown>) => ({
  json: { done: true, totals: by },
});

const tests = {
  $schema: "../../tests.hooks.schema.json",
  params,
  tests: [
    {
      name: "先参加，玩完网页交凭证：当场结算 0.60",
      steps: [
        {
          hook: "onUserJoin",
          who: "小明",
          expect: { player: { message: "参加了，玩完自动领取" } },
        },
        {
          who: "小明",
          input: good,
          expect: {
            player: {
              settled: 60,
              message: "领取 0.60 LDC",
              announce: "领走了 0.60 LDC",
            },
          },
        },
      ],
    },
    {
      name: "关了网页没领：服务推送同一张凭证，一样结算",
      players: { 小明: {} },
      hook: "onBackendUserEvent",
      who: "小明",
      input: good,
      expect: { player: { settled: 60, message: "领取 0.60 LDC" } },
    },
    refused(
      "超过每人最多（每局奖励 × 局数）：不记",
      good,
      "凭证上的金额超过了每人最多，没有记上",
      { params: { ...params, rounds: 1 } },
    ),
    {
      name: "奖池只剩一点：领剩下的",
      hongbao: { total: 100 },
      players: { 小明: {} },
      claims: [
        {
          user: { id: 20001, username: "小王" },
          amount: 70,
          input: "v1.占位",
          at: "2026-10-24T11:30:00+08:00",
        },
      ],
      who: "小明",
      input: good,
      expect: {
        player: { settled: 30, message: "领取 0.30 LDC（奖池只剩这么多）" },
      },
    },
    refused("别人的凭证", await v(10002, 60), "这张凭证不是你的"),
    refused(
      "别的红包的凭证",
      await v(10001, 60, OPENED - 3_600_000),
      "这张凭证不是这个红包的",
    ),
    refused(
      "改过金额：签名对不上",
      good.replace(".60.", ".90."),
      "凭证核对不上，请回到网页重新领取",
    ),
    refused(
      "不认识的钥匙",
      good.replace(`.${signer.kid}.`, ".zz9."),
      "这张凭证的钥匙已经停用，请回到网页重新领取",
    ),
    refused(
      "不是凭证（手打）",
      "我配完了",
      "请在翻牌配对的网页里玩，玩完会自动领取",
    ),
    {
      name: "三方积分红包：按最小单位领",
      hongbao: {
        total: 5000,
        points: { name: "星星", unit: "星星", step: "1" },
      },
      players: { 小明: {} },
      who: "小明",
      input: good,
      expect: { player: { settled: 60, message: "领取 60 星星" } },
    },
    {
      name: "红包结束：没领的按服务说的结算，领过的不再算，没玩过的没有",
      steps: [
        join1,
        join2,
        join3,
        { who: "小明", input: good, expect: { player: { settled: 60 } } },
        end(totals({ 10001: 60, 10002: 30 }), {
          people: {
            小红: {
              settled: 30,
              message: "红包结束了，没领的 0.30 LDC 结算给你",
            },
            小李: {
              settled: 0,
              message: "红包结束了，没有要结算的奖励",
            },
          },
        }),
      ],
    },
    {
      name: "结束时服务说的数不对：每人不超过上限，奖池不够时先参加的先拿",
      hongbao: { total: 100 },
      players: { 小明: {}, 小红: {}, 小李: {} },
      ...end(totals({ 10001: 9999, 10002: 60, 10003: "60" }), {
        people: {
          小明: { settled: 90 },
          小红: { settled: 10 },
          小李: { settled: 0 },
        },
      }),
    },
    {
      name: "结束时服务超时、出错：30 秒后再问，问到了就结算",
      steps: [
        join1,
        end({ error: "timeout" }, { retryAfter: 30 }),
        end({ status: 500 }, { retryAfter: 30 }),
        end(totals({ 10001: 90 }), { people: { 小明: { settled: 90 } } }),
      ],
    },
    {
      name: "问了 3 分钟都连不上：不发，给每个人写一句原因",
      hongbao: { endsAt: "2026-10-24T14:00:00+08:00" },
      steps: [
        join1,
        end({ error: "unreachable" }, { retryAfter: 30 }),
        end(
          { error: "unreachable" },
          {
            people: {
              小明: {
                settled: 0,
                message: "红包结束了，但一直连不上游戏，没领的奖励没能结算",
              },
            },
            view: { summary: "红包结束时连不上游戏，没领的奖励没能结算" },
          },
          "2026-10-24T14:03:30+08:00",
        ),
      ],
    },
  ],
};
await Bun.write(
  join(root, "tests.json"),
  `${JSON.stringify(tests, null, 2)}\n`,
);

const simulate = {
  $schema: "../../simulate.hooks.schema.json",
  hongbao: {
    title: "翻牌配对",
    total: 1000,
    openedAt: new Date(OPENED).toISOString(),
  },
  params,
  // 小明自己领，小红的由服务推送，小李的等到红包结束
  steps: [
    { hook: "onUserJoin", who: "小明" },
    { hook: "onUserJoin", who: "小红" },
    { hook: "onUserJoin", who: "小李" },
    { who: "小明", input: good },
    { hook: "onBackendUserEvent", who: "小红", input: await v(10002, 30) },
    { hook: "onHongbaoEnd", fetch: [{ url, error: "timeout" }] },
    {
      hook: "onHongbaoEnd",
      fetch: [{ url, ...totals({ 10001: 60, 10002: 30, 10003: 90 }) }],
    },
  ],
};
await Bun.write(
  join(root, "simulate.json"),
  `${JSON.stringify(simulate, null, 2)}\n`,
);
console.log(
  `写好了：judge.js 的公钥（${signer.kid}）、tests.json ${tests.tests.length} 条、simulate.json`,
);
