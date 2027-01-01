// 答题：发红包的人写一张题目和答案的表，每人抽一道，答对的领一份。
// - 题目和答案都结束后公开（revealAtEnd）。
// - 每人的题用 tools.userRandom 抽：同一个人提交几次都是同一道。
// - 第一次提交时，回复里写着题目，题目也写进只给这个人看的数据（view），
//   红包页上一直看得到；之后最多再答几次是参数，答满了就结算，没领到。
// - 答案比较前用 tools.text.normalize：不分大小写和全半角，空白合并。
// - 奖池按“几个人能领”平均分，答对就结算；分完红包自动结束。
// 金额都是整数，单位是分。

export const meta = {
  name: "答题",
  description: "每人抽一道题，答对的领一份",
};

export const params = [
  {
    key: "questions",
    label: "题目和答案",
    hint: "每人随机抽一道；答案不分大小写和全半角",
    type: "table",
    revealAtEnd: true,
    columns: [
      { key: "question", label: "题目", type: "text", maxLength: 60 },
      { key: "answer", label: "答案", type: "text", maxLength: 40 },
    ],
    minRows: 1,
    maxRows: 100,
  },
  {
    key: "tries",
    label: "每人最多答几次",
    hint: "看到题目以后",
    type: "integer",
    min: 1,
    max: 10,
    default: 3,
  },
  {
    key: "winners",
    label: "几个人能领",
    hint: "奖池按这么多份平均分",
    type: "integer",
    min: 1,
    max: 1000,
    default: 10,
  },
];

export const hongbao = {
  prompt: "第一次随便输入，回复里有你的题目",
};

/**
 * @typedef {{ question: string, answer: string }} Row
 * @typedef {{ questions: Row[], tries: number, winners: number }} Quiz
 */

/**
 * @param {import("../../judge").Params} params
 * @param {{ total: number }} hongbao
 */
export function check(params, hongbao) {
  const { winners } = /** @type {Quiz} */ (params);
  return winners > hongbao.total
    ? [
        {
          key: "winners",
          message: `奖池不够 ${winners} 个人每人 0.01`,
        },
      ]
    : [];
}

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit({ input, player, params }, tools) {
  const { questions, tries, winners } = /** @type {Quiz} */ (params);
  // 写给提交的这个人：加多少、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  // 第一次提交只是看题，之后能答 tries 次。
  if (player.attempts > tries)
    return me({ message: `已经答了 ${tries} 次，不能再答了` });
  const { question, answer } = tools.userRandom.pick(questions);
  if (tools.text.normalize(input) === tools.text.normalize(answer))
    return me({
      add: tools.money.even(winners),
      settle: true,
      message: "答对了！",
    });
  if (player.attempts === 0)
    return me({
      message: `你的题目：${question}（能答 ${tries} 次）`,
      view: { summary: `你的题目：${question}` },
    });
  const left = tries - player.attempts;
  if (left > 0)
    return me({ message: `不对，还能答 ${left} 次。题目：${question}` });
  return me({ settle: true, message: "不对，次数用完了" });
}
