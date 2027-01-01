// 按等级发：按 LINUX DO 信任等级发不同的金额，可以再加一个口令。
// - 每个等级一个金额参数，不填就是这个等级不发。
// - 填了口令，输入要和它一样（不分大小写和全半角）才发；口令结束后公开。
// - 奖池剩下的不够这个金额，就领到剩下的全部（见 AGENTS.md 的“钱怎么算”）。
// 金额都是整数个最小单位（LDC 和🐟是分）；金额都从参数来，写了 meta.points，三方积分红包也能用。

export const meta = {
  name: "按等级发",
  description: "按信任等级发不同的金额",
  points: true,
};

const levels = [0, 1, 2, 3, 4];

export const params = [
  {
    key: "password",
    label: "口令",
    hint: "填了就要输入对才发",
    type: "text",
    maxLength: 40,
    required: false,
    // 参数谁都看得到，口令要等结束后才公开
    revealAtEnd: true,
  },
  ...levels.map((level) => ({
    key: `lv${level}`,
    label: `${level} 级发多少`,
    hint: "不填就不发",
    type: "money",
    min: 1,
    required: false,
  })),
];

export const hongbao = {
  prompt: "输入口令",
};

/** @param {import("../../judge").Params} params */
export function check(params) {
  return levels.every((level) => params[`lv${level}`] === null)
    ? [{ key: "lv1", message: "至少给一个等级填金额" }]
    : [];
}

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit({ input, player, params }, tools) {
  const { level } = player;
  // 写给提交的这个人：加多少、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const password = /** @type {string | null} */ (params.password);
  if (
    password &&
    tools.text.normalize(input) !== tools.text.normalize(password)
  )
    return me({ message: "口令不对" });
  if (level === null) return me({ message: "看不到你的信任等级，发不了" });
  const amount = /** @type {number | null} */ (params[`lv${level}`]);
  if (amount === null) return me({ message: `${level} 级没有这个红包` });
  return me({
    add: amount,
    settle: true,
    message: `${level} 级，发 ${tools.money.format(amount)}`,
  });
}
