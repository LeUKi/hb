// 翻牌配对：游戏在作者的服务上跑（发牌、核对、记钱、管预算），判定器只验服务签的领取凭证。
// 做法见开发包 AGENTS.md「中大型游戏：游戏放在自己的服务上」和「做游戏的经验」；服务在 service/（hub.ts 管红包，voucher.ts 签凭证）。
//
// 凭证：v1.<开放时间毫秒>.<LINUX DO ID>.<金额（最小单位）>.<钥匙>.<签名>
// - 一人一张：他的几局都完了（或者游戏里分完、快截止）时签，金额是他一共得的；之后再要回同一张。没有奖励的不签。
// - 签名 ES256（P-256），对前面几段签；公钥按钥匙编号查。
// - 这里的公钥是本机开发用的（bun run sign 生成）；服务启动时换成自己那把钥匙的，测试凭证也重签，
//   发布时从 <网页>/judge/judge.js 和 tests.json 取。

export const meta = {
  name: "翻牌配对",
  description: "翻开两张一样的就配上，翻错的次数有限，配完一局拿一份",
  page: "https://game.example.com/",
  // 三方积分红包也能用：所有金额都是多少个最小单位（服务按红包信息的 units 记账、签凭证）
  points: true,
};

// 难度是预设：牌数和翻错上限跟着它走（service/game.ts 的 LEVELS），发红包的人不用一项项填
export const params = [
  {
    key: "level",
    label: "难度",
    type: "choice",
    default: "normal",
    options: [
      { value: "easy", label: "简单", hint: "12 张牌，每局最多翻错 8 次" },
      { value: "normal", label: "普通", hint: "16 张牌，每局最多翻错 10 次" },
      { value: "hard", label: "困难", hint: "20 张牌，每局最多翻错 10 次" },
    ],
  },
  {
    key: "rounds",
    label: "每人几局",
    hint: "每局配完拿一份，输了也算一局",
    type: "integer",
    min: 1,
    max: 5,
    default: 3,
  },
  {
    key: "prize",
    label: "每局奖励",
    hint: "配完一局拿多少",
    type: "money",
    min: 1,
    default: 30,
  },
];

export const hongbao = {
  title: "翻牌配对",
  total: { default: 1000 },
  prompt: "在网页里玩，玩完网页会替你领取",
  deadline: { value: 2, unit: "hours" },
  pageAutoOpen: true,
  note: "[打开翻牌配对开始玩](#附带网页)\n每次翻两张，一样的就配上。翻错的次数有限，配完一局拿一份。\n奖励先到先得，游戏里分完就停。玩完网页会替你领取；截止前没领的，退回给发红包的人。",
};

/** 按最小单位写金额（check、explain 拿不到 tools） */
const money = (hb, v) => {
  const step = hb.step ?? "0.01";
  const digits = step.includes(".") ? step.split(".")[1].length : 0;
  return `${(v * Number(step)).toFixed(digits)} ${hb.unit ?? "LDC"}`;
};

export function check(params, hb) {
  return params.prize > hb.total
    ? [{ key: "prize", message: "每局奖励不能超过奖池" }]
    : [];
}

export function explain(params, hb) {
  const rounds = Math.floor(hb.total / params.prize);
  return {
    summary: [
      `配完一局拿 ${money(hb, params.prize)}，每人 ${params.rounds} 局，每人最多 ${money(hb, params.prize * params.rounds)}`,
      "游戏里分完或截止前 2 分钟停止，玩了没领的退回给你",
    ],
    hints: {},
    warnings: rounds < 10 ? { prize: `奖池只够配完大约 ${rounds} 局` } : {},
  };
}

// 公钥。换钥匙要发新版本，旧钥匙留到用它开放的红包都结束
const PUBLIC_KEYS = {
  k1: {
    kty: "EC",
    crv: "P-256",
    x: "ZTRkhEIlmAwfmls5YjqhfJ4nsRuo49tsSaiX3eYkkow",
    y: "y3WyiQY7Y0Z-CV22wyTweR3q9R4nM_KMuCu99dqPp0Y",
  },
};
const VOUCHER =
  /^v1\.(\d{1,15})\.(\d{1,15})\.(\d{1,15})\.([a-z0-9]{1,8})\.([A-Za-z0-9_-]{86})$/;
const bytes = (text) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );

/**
 * @param {import("../../judge").Submission} submission
 * @param {import("../../judge").Tools} tools
 * @returns {Promise<import("../../judge").Verdict>}
 */
export async function judge(submission, tools) {
  const { input, user, hongbao: hb, params } = submission;
  const fmt = (v) => `${tools.money.format(v)} ${hb.unit ?? "LDC"}`;
  const parts = VOUCHER.exec(input);
  if (!parts) return { message: "请在翻牌配对的网页里玩，玩完网页会替你领取" };
  const [, openedAt, id, amount, kid, signature] = parts;
  if (!Object.hasOwn(PUBLIC_KEYS, kid))
    return { message: "这张凭证的钥匙已经停用，请回到网页重新领取" };
  if (Number(openedAt) !== hb.openedAt)
    return { message: "这张凭证不是这个红包的" };
  if (Number(id) !== user.id) return { message: "这张凭证不是你的" };
  const key = await crypto.subtle.importKey(
    "jwk",
    PUBLIC_KEYS[kid],
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const signed = new TextEncoder().encode(
    input.slice(0, -signature.length - 1),
  );
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    bytes(signature),
    signed,
  );
  if (!valid) return { message: "凭证核对不上，请回到网页重新领取" };
  const wanted = Number(amount);
  if (wanted > params.prize * params.rounds)
    return { message: "凭证上的金额超过了每人最多，没有记上" };
  const add = Math.min(wanted, hb.unclaimed);
  return {
    add,
    settle: true,
    message:
      add < wanted ? `领取 ${fmt(add)}（奖池只剩这么多）` : `领取 ${fmt(add)}`,
    announce: `翻牌配对领走了 ${fmt(add)}`,
  };
}
