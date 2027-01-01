// 前 N 个答对的：前几个答对的各拿一大份，之后答对的拼手气。
// - 答案结束后公开，比较前用 tools.text.normalize：不分大小写和全半角。
// - 拼手气用 tools.money.lucky("double", n)（微信同款），n 是前几个加上拼手气的
//   份数；结束后公开种子，谁都能重放。
// - 答对就加钱并且马上结算；每人最多答几次是参数，答满了就结算，没领到。
// 金额都是整数个最小单位（LDC 和🐟是分）；金额都从参数来，写了 meta.points，三方积分红包也能用。

export const meta = {
  name: "前 N 个答对的",
  description: "前几个答对的拿大份，之后答对的拼手气",
  points: true,
};

export const params = [
  {
    key: "answer",
    label: "答案",
    hint: "不分大小写和全半角",
    type: "text",
    maxLength: 100,
    revealAtEnd: true,
  },
  {
    key: "first",
    label: "前几个",
    type: "integer",
    min: 1,
    max: 1000,
    default: 3,
  },
  {
    key: "firstAmount",
    label: "前几个每人发多少",
    type: "money",
    min: 1,
    default: 500,
  },
  {
    key: "lucky",
    label: "之后拼手气几份",
    type: "integer",
    min: 1,
    max: 1000,
    default: 7,
  },
  {
    key: "tries",
    label: "每人最多答几次",
    type: "integer",
    min: 1,
    max: 100,
    default: 3,
  },
];

export const hongbao = {
  prompt: "输入答案",
};

/**
 * @typedef {{ answer: string, first: number, firstAmount: number, lucky: number, tries: number }} First
 */

/** 500 写成 "5.00"：check 拿不到 tools。 */
const yuan = (cents) => (cents / 100).toFixed(2);

/**
 * @param {import("../../judge").Params} params
 * @param {{ total: number }} hongbao
 */
export function check(params, hongbao) {
  const { first, firstAmount, lucky } = /** @type {First} */ (params);
  // 拼手气的每份至少 0.01。
  const needed = first * firstAmount + lucky;
  return needed > hongbao.total
    ? [
        {
          key: "firstAmount",
          message: `总奖池不够：前 ${first} 个就要 ${yuan(first * firstAmount)} LDC`,
        },
      ]
    : [];
}

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit({ input, player, claims, params }, tools) {
  const { answer, first, firstAmount, lucky, tries } = /** @type {First} */ (
    params
  );
  // 写给提交的这个人：加多少、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  if (player.attempts >= tries)
    return me({ message: `已经答了 ${tries} 次，不能再答了` });
  if (tools.text.normalize(input) !== tools.text.normalize(answer)) {
    const left = tries - player.attempts - 1;
    if (left > 0) return me({ message: `不对，还能答 ${left} 次` });
    return me({ settle: true, message: "不对，次数用完了" });
  }
  if (claims.length < first)
    return me({
      add: firstAmount,
      settle: true,
      message: `第 ${claims.length + 1} 个答对！`,
    });
  return me({
    add: tools.money.lucky("double", first + lucky),
    settle: true,
    message: "答对了，拼手气",
  });
}
