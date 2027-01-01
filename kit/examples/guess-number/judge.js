// 猜数字：发红包的人定最大值和答案，从 1 猜到最大，猜中的领一份。
// - 答案结束后公开（revealAtEnd）：开放时只公布封存值。
// - 每人最多猜几次也是参数：红包站不限次数，代码按 player.attempts 自己数；
//   次数用完就结算，没领到。
// - 回复“大了”“小了”和还能猜几次；奖池按“几个人能领”平均分，猜中就结算，
//   分完红包自动结束。
// 金额都是整数，单位是分。

export const meta = {
  name: "猜数字",
  description: "猜 1 到最大值之间的整数，猜中的领一份",
};

export const params = [
  {
    key: "max",
    label: "最大",
    hint: "从 1 猜到这个数",
    type: "integer",
    min: 2,
    max: 1000000,
    default: 100,
  },
  {
    key: "answer",
    label: "答案",
    hint: "1 到最大之间",
    type: "integer",
    min: 1,
    max: 1000000,
    revealAtEnd: true,
  },
  {
    key: "tries",
    label: "每人最多猜几次",
    type: "integer",
    min: 1,
    max: 100,
    default: 5,
  },
  {
    key: "winners",
    label: "几个人能领",
    hint: "奖池按这么多份平均分",
    type: "integer",
    min: 1,
    max: 1000,
    default: 5,
  },
];

export const hongbao = {
  prompt: "猜一个整数",
};

/**
 * @typedef {{ max: number, answer: number, tries: number, winners: number }} Guess
 */

/**
 * @param {import("../../judge").Params} params
 * @param {{ total: number }} hongbao
 */
export function check(params, hongbao) {
  const { max, answer, winners } = /** @type {Guess} */ (params);
  const problems = [];
  if (answer > max)
    problems.push({ key: "answer", message: `答案不能大于最大（${max}）` });
  if (winners > hongbao.total)
    problems.push({
      key: "winners",
      message: `奖池不够 ${winners} 个人每人 0.01`,
    });
  return problems;
}

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit({ input, player, params }, tools) {
  const { max, answer, tries, winners } = /** @type {Guess} */ (params);
  // 写给提交的这个人：加多少、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  if (player.attempts >= tries)
    return me({ message: `已经猜了 ${tries} 次，不能再猜了` });
  const guess = /^\d+$/.test(input) ? Number(input) : 0;
  if (guess < 1 || guess > max)
    return me({ message: `请输入 1 到 ${max} 之间的整数` });
  if (guess === answer)
    return me({
      add: tools.money.even(winners),
      settle: true,
      message: "猜中了！",
    });
  const left = tries - player.attempts - 1;
  const hint = guess > answer ? "大了" : "小了";
  if (left > 0) return me({ message: `${hint}，还能猜 ${left} 次` });
  return me({ settle: true, message: `${hint}，次数用完了` });
}
