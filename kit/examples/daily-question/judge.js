// 每日一题：一天一道题，当天答对的领，每天有几份名额。
// - 第 1 行是开放当天（北京时间）的题，往后一天一行；题目和答案结束后公开。
// - 奖池按“题数 × 每天几份”平均分；答对就加钱并且马上结算。
// - 当天的名额按已领记录（claims）里当天领的数；结算过的人不能再提交。
// - 答错时回复里写着今天的题；每人最多答错几次是参数，到了就结算，没领到。当天发完了再来的不算。
// 金额都是整数，单位是分。

export const meta = {
  name: "每日一题",
  description: "每天一道题，当天答对的领，每天有名额",
};

export const params = [
  {
    key: "questions",
    label: "每天的题",
    hint: "第 1 行是开放当天的题，往后一天一行",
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
    key: "perDay",
    label: "每天几份",
    type: "integer",
    min: 1,
    max: 1000,
    default: 3,
  },
  {
    key: "tries",
    label: "每人最多答错几次",
    type: "integer",
    min: 1,
    max: 20,
    default: 5,
  },
];

export const hongbao = {
  deadline: { value: 7, unit: "days" },
  prompt: "输入今天这道题的答案",
};

/**
 * @typedef {{ question: string, answer: string }} Row
 * @typedef {{ questions: Row[], perDay: number, tries: number }} Daily
 */

/**
 * @param {import("../../judge").Params} params
 * @param {{ total: number }} hongbao
 */
export function check(params, hongbao) {
  const { questions, perDay } = /** @type {Daily} */ (params);
  return questions.length * perDay > hongbao.total
    ? [
        {
          key: "perDay",
          message: `${questions.length} 道题、每天 ${perDay} 份，奖池不够每份 0.01`,
        },
      ]
    : [];
}

const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" });

/** 北京时间的第几天，从 1970-01-01 数起。 */
const dayOf = (ms) => Math.floor(Date.parse(day.format(ms)) / 86400000);

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit(
  { input, player, now, claims, hongbao, params },
  tools,
) {
  const { questions, perDay, tries } = /** @type {Daily} */ (params);
  // 写给提交的这个人：加多少、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const today = dayOf(now);
  const row = questions[today - dayOf(hongbao.openedAt)];
  if (!row) return me({ message: "题都出完了" });
  if (claims.filter((claim) => dayOf(claim.at) === today).length >= perDay)
    return me({ message: `今天的 ${perDay} 份发完了，明天再来` });
  if (tools.text.normalize(input) === tools.text.normalize(row.answer))
    return me({
      add: tools.money.even(questions.length * perDay),
      settle: true,
      message: "答对了！",
    });
  // 答错几次自己数：player.attempts 把名额发完以后来的也算上
  const wrong = (player.state?.wrong ?? 0) + 1;
  return me({
    state: { wrong },
    settle: wrong >= tries,
    message: `不对。今天的题：${row.question}`,
  });
}
