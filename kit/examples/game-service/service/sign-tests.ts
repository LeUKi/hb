// 本机：把开发钥匙（secrets/dev.jwk，没有就生成）的公钥写进 judge.js，
// 用它签好 tests.json 和 simulate.json 里的凭证。服务启动时会换成服务器那把钥匙重签（judge-bundle.ts）。
// 运行：bun run sign
import { join } from "node:path";
import { loadOrCreateKey, publicOf, Signer } from "./voucher";

const root = new URL("..", import.meta.url).pathname;
const jwk = await loadOrCreateKey(join(root, "secrets/dev.jwk"));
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

// 测试里的开放时间：开发包默认的（提交时间 2026-10-24 12:00 北京时间的前一小时）
const OPENED = Date.parse("2026-10-24T03:00:00Z");
const me = 10000;
const v = (amount: number, o: { id?: number; openedAt?: number } = {}) =>
  signer.sign({ openedAt: o.openedAt ?? OPENED, id: o.id ?? me, amount });
const good = await v(60);

const tests = {
  $schema: "../../tests.schema.json",
  params: { level: "normal", rounds: 3, prize: 30 },
  tests: [
    {
      name: "凭证对得上：领取 0.60",
      input: good,
      expect: { add: 60, settle: true, settled: 60, message: "领取 0.60 LDC" },
    },
    {
      name: "超过每人最多（每局奖励 × 局数）：不记",
      params: { rounds: 1 },
      input: good,
      expect: {
        add: 0,
        settled: null,
        message: "凭证上的金额超过了每人最多，没有记上",
      },
    },
    {
      name: "奖池只剩一点：领剩下的",
      hongbao: { total: 100 },
      claims: [
        {
          user: { id: 20001, username: "小明" },
          amount: 70,
          input: "v1.占位",
          at: "2026-10-24T11:30:00+08:00",
        },
      ],
      input: good,
      expect: {
        add: 30,
        settle: true,
        message: "领取 0.30 LDC（奖池只剩这么多）",
      },
    },
    {
      name: "别人的凭证",
      input: await v(60, { id: 10001 }),
      expect: { add: 0, settled: null, message: "这张凭证不是你的" },
    },
    {
      name: "别的红包的凭证",
      input: await v(60, { openedAt: OPENED - 3_600_000 }),
      expect: { add: 0, settled: null, message: "这张凭证不是这个红包的" },
    },
    {
      name: "改过金额：签名对不上",
      input: good.replace(".60.", ".90."),
      expect: {
        add: 0,
        settled: null,
        message: "凭证核对不上，请回到网页重新领取",
      },
    },
    {
      name: "不认识的钥匙",
      input: good.replace(`.${signer.kid}.`, ".zz9."),
      expect: {
        add: 0,
        settled: null,
        message: "这张凭证的钥匙已经停用，请回到网页重新领取",
      },
    },
    {
      name: "三方积分红包：按最小单位领",
      hongbao: {
        total: 5000,
        points: { name: "星星", unit: "星星", step: "1" },
      },
      input: good,
      expect: { add: 60, settle: true, settled: 60, message: "领取 60 星星" },
    },
    {
      name: "不是凭证（手打）",
      input: "我配完了",
      expect: {
        add: 0,
        settled: null,
        message: "请在翻牌配对的网页里玩，玩完网页会替你领取",
      },
    },
  ],
};
await Bun.write(
  join(root, "tests.json"),
  `${JSON.stringify(tests, null, 2)}\n`,
);

const simulate = {
  $schema: "../../simulate.schema.json",
  hongbao: { title: "翻牌配对", total: 1000 },
  params: { level: "normal", rounds: 3, prize: 30 },
  submissions: [
    { who: "小李", input: await v(60, { id: 10001 }) },
    { who: "小明", input: "我配完了" },
  ],
};
await Bun.write(
  join(root, "simulate.json"),
  `${JSON.stringify(simulate, null, 2)}\n`,
);
console.log(
  `写好了：judge.js 的公钥（${signer.kid}）、tests.json ${tests.tests.length} 条、simulate.json`,
);
