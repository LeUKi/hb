// 翻牌配对：游戏在作者的服务上跑（发牌、核对、记钱、管预算），判定器只管发钱。
// 做法见开发包 AGENTS.md 的“中大型游戏：游戏放在自己的服务上”和“做游戏的经验”；
// 服务在 service/（hub.ts 管红包，voucher.ts 签凭证，payout.ts 替没领的人推送）。
//
// 钱怎么到每个人手里，前一道没成还有后一道：
// - onUserJoin          在网页上点“开始”就参加，服务只让参加过的人玩
// - onUserSubmit        玩完了，网页替玩家交领取凭证，核对以后当场结算
// - onBackendUserEvent  关了网页没领的，服务推送同一张凭证，用同一份代码
// - onHongbaoEnd        红包结束时再问一次服务，还没结算的人一起结算
// 判定器出错、红包暂停以后才结束的，onHongbaoEnd 不会执行，没领的就结算不了。
//
// 凭证：v1.<开放时间毫秒>.<LINUX DO ID>.<金额（最小单位）>.<钥匙>.<签名>
// - 一人一张：几局都完了（或者游戏里分完、快截止）时签，金额是这个人一共得的；之后再要回同一张。没有奖励的不签。
// - 签名 ES256（P-256），签的是它前面的全部文字；公钥按钥匙编号查。
// - 这里的公钥是本机开发用的（bun run sign 生成）；服务启动时换成自己那把钥匙的，GAME 换成自己的域名，
//   测试凭证也重签，发布时从 <网页>/judge/judge.js 和 tests.json 取。

/** 游戏的服务：网页、后端推送、结束时问它，都是这一个域名。 */
const GAME = "https://game.example.com";

/** 只收这个服务签的推送，公钥在它的 /.well-known/hb-keys.json。 */
export const backend = GAME;
/** 只有结束时联网：平时领取不联网，不用一个一个排队。 */
export const network = [
  { url: `${GAME}/api/result`, token: true, only: ["onHongbaoEnd"] },
];

export const meta = {
  name: "翻牌配对",
  description: "翻开两张一样的就配上，翻错的次数有限，配完一局拿一份",
  page: `${GAME}/`,
  // 只能在网页里玩：点「开」直接打开网页，没有输入框
  pageOnly: true,
  // 三方积分红包也能用：所有金额都是多少个最小单位（服务按红包信息的 units 记账、签凭证）
  points: true,
};

// 难度是预设：牌数和翻错上限跟着它走（service/game.ts 的 LEVELS），红包作者不用一项项填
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
  deadline: { value: 2, unit: "hours" },
  pageAutoOpen: true,
  note: "[打开翻牌配对开始玩](#附带网页)\n每次翻两张，一样的就配上。翻错的次数有限，配完一局拿一份。\n奖励先到先得，游戏里分完就停。玩完自动领取，关了网页也会到账。",
};

/** 按最小单位写金额（check、explain 拿不到 tools） */
const money = (hb, v) => {
  const step = hb.step ?? "0.01";
  const digits = step.includes(".") ? step.split(".")[1].length : 0;
  return `${(v * Number(step)).toFixed(digits)} ${hb.unit ?? "LDC"}`;
};

/**
 * 用 LDC 商户发的红包，每人默认最多 800 LDC，超出的部分红包站加不上。check 看不到有没有
 * 打开“单份可以超过 800 LDC”，所以这个玩法都按 800 算
 */
const MOST_LDC = 80_000;

export function check(params, hb) {
  if (params.prize > hb.total)
    return [{ key: "prize", message: "每局奖励不能超过奖池" }];
  return hb.unit === "LDC" && most(params) > MOST_LDC
    ? [
        {
          key: "prize",
          message: `每局奖励 × 每人几局是 ${money(hb, most(params))}，这个玩法每人最多 800 LDC`,
        },
      ]
    : [];
}

export function explain(params, hb) {
  const rounds = Math.floor(hb.total / params.prize);
  return {
    summary: [
      `配完一局拿 ${money(hb, params.prize)}，每人 ${params.rounds} 局，每人最多 ${money(hb, params.prize * params.rounds)}`,
      "游戏里分完或截止前 2 分钟停止，没分完的退回给你",
    ],
    hints: {},
    warnings: rounds < 10 ? { prize: `奖池只够配完大约 ${rounds} 局` } : {},
  };
}

// 签凭证的公钥。换钥匙要发新版本，旧钥匙留到用它开放的红包都结束
const PUBLIC_KEYS = {
  k1: {
    kty: "EC",
    crv: "P-256",
    x: "MSWnr8yKXbcAYZFv3J6QlULzKyxIYS_XvnM3eNO3EHo",
    y: "FADPsie2KwqUoCYO3TfZ7vv8E3t49t7ZSYUMSX0vbLw",
  },
};
const VOUCHER =
  /^v1\.(\d{1,15})\.(\d{1,15})\.(\d{1,15})\.([a-z0-9]{1,8})\.([A-Za-z0-9_-]{86})$/;
const bytes = (text) =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );

/** 每人最多：每局奖励 × 局数。服务说的再多，也只发这么多。 */
const most = (params) => params.prize * params.rounds;

/** 一张凭证只认这个红包、这个人：对得上就有 amount，对不上就有 problem。 */
async function readVoucher(input, player, hongbao) {
  const parts = VOUCHER.exec(input);
  if (!parts) return { problem: "请在翻牌配对的网页里玩，玩完会自动领取" };
  const [, openedAt, id, amount, kid, signature] = parts;
  if (!Object.hasOwn(PUBLIC_KEYS, kid))
    return { problem: "这张凭证的钥匙已经停用，请回到网页重新领取" };
  if (Number(openedAt) !== hongbao.openedAt)
    return { problem: "这张凭证不是这个红包的" };
  if (Number(id) !== player.id) return { problem: "这张凭证不是你的" };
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
  return valid
    ? { amount: Number(amount) }
    : { problem: "凭证核对不上，请回到网页重新领取" };
}

/** @type {import("../../judge").OnUserJoin} */
export function onUserJoin({ player }) {
  return { players: [{ id: player.id, message: "参加了，玩完自动领取" }] };
}

/** @type {import("../../judge").OnUserSubmit} */
export async function onUserSubmit({ input, player, hongbao, params }, tools) {
  // 写给提交的这个人：加多少、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const { amount, problem } = await readVoucher(input, player, hongbao);
  if (problem) return me({ message: problem });
  if (amount > most(params))
    return me({ message: "凭证上的金额超过了每人最多，没有记上" });
  const add = Math.min(amount, hongbao.unclaimed);
  const sum = `${tools.money.format(add)} ${hongbao.unit}`;
  return me({
    add,
    settle: true,
    message: `领取 ${sum}${add < amount ? "（奖池只剩这么多）" : ""}`,
    announce: `领走了 ${sum}`,
  });
}

/** 服务替玩家推送的凭证，和玩家自己交的一样判。要写出来，不写就不收。 */
export const onBackendUserEvent = onUserSubmit;

/** 问服务每个人一共得了多少：{ 编号: 金额 }。连不上、出错、没说完都是 null。 */
async function askService() {
  try {
    // 是哪个红包，服务从请求带的 X-Hb-Token 里读
    const answer = await fetch(`${GAME}/api/result`);
    const result = answer.ok ? await answer.json() : null;
    return result?.done === true ? result.totals : null;
  } catch {
    return null;
  }
}

/** @type {import("../../judge").OnHongbaoEnd} */
export async function onHongbaoEnd(
  { players, params, hongbao, canRetry },
  tools,
) {
  // players 只有参加过、还没结算的人：领过的不会再算一次
  if (players.length === 0) return {};
  const totals = await askService();
  if (!totals && canRetry) return { retryAfter: 30 };
  if (!totals)
    return {
      view: { summary: "红包结束时连不上游戏，没领的奖励没能结算" },
      players: players.map(({ id }) => ({
        id,
        message: "红包结束了，但一直连不上游戏，没领的奖励没能结算",
      })),
    };
  let left = hongbao.unclaimed;
  return {
    players: players.map(({ id }) => {
      // 参加了却没玩过的人，服务不认识：没有奖励，不算出错
      const total = Number.isSafeInteger(totals[id]) ? totals[id] : 0;
      const add = Math.max(0, Math.min(total, most(params), left));
      left -= add;
      const sum = `${tools.money.format(add)} ${hongbao.unit}`;
      return {
        id,
        add,
        message:
          add > 0
            ? `红包结束了，没领的 ${sum} 结算给你`
            : "红包结束了，没有要结算的奖励",
      };
    }),
  };
}
