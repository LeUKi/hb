// 数字炸弹：1 到最大里埋一颗炸弹，大家轮流猜。猜过的数和安全区间公开（view），
// 每次猜都写一条动态（announce）。踩中的领一份（奖池按炸弹的颗数平均分）并且
// 马上结算，接着埋下一颗、区间重来；最后一颗踩中，奖池分完，红包自动结束。
// 配套的网页在 page/index.html。
// - 炸弹在哪只有代码知道：放在 state 里。第一颗开放时由 onHongbaoOpen 埋下，
//   Math.random() 来自封存的种子，结束后谁都能核对。
// - 不限次数，谁都能接着猜；同一个人两次提交之间要隔一会儿，这是红包站管的。
// 金额都是整数，单位是分。

export const meta = {
  name: "数字炸弹",
  description: "1 到最大里藏一颗炸弹，大家轮流猜，踩中的领一份",
  // 网页放到静态托管上以后，在这里写它的地址，用这个判定器发红包时一起带上：
  // page: "https://你的网页地址/",
};

export const params = [
  {
    key: "max",
    label: "最大",
    hint: "炸弹埋在 1 到这个数之间",
    type: "integer",
    min: 10,
    max: 1000,
    default: 100,
  },
  {
    key: "bombs",
    label: "几颗炸弹",
    hint: "踩中一颗领一份，奖池按颗数平均分",
    type: "integer",
    min: 1,
    max: 100,
    default: 5,
  },
];

export const hongbao = {
  prompt: "猜一个数",
  title: "数字炸弹",
  // 带网页：进红包页就打开网页；说明第一行就是打开网页的按钮（说明长了会折叠）。
  pageAutoOpen: true,
  note: "[打开数字炸弹，点格子开始猜](#附带网页)\n1 到最大里藏着一颗炸弹，大家轮流猜，猜过的数和安全区间都公开。踩中的领一份，接着埋下一颗。",
};

/**
 * @typedef {{ max: number, bombs: number, bomb: number, low: number, high: number, guessed: number[], round: number }} Field
 */

/** 公开的部分：炸弹在哪不放进来。 */
function viewOf(/** @type {Field} */ field) {
  const { max, bombs, low, high, guessed, round } = field;
  return {
    summary: `第 ${round} 颗炸弹 · ${low === high ? `只剩 ${low}` : `安全区间 ${low}–${high}`}`,
    data: { max, bombs, low, high, guessed, round },
  };
}

/** 埋第几颗：区间重来。 */
function bury(
  /** @type {number} */ max,
  /** @type {number} */ bombs,
  /** @type {number} */ round,
) {
  /** @type {Field} */
  const field = {
    max,
    bombs,
    bomb: 1 + Math.floor(Math.random() * max),
    low: 1,
    high: max,
    guessed: [],
    round,
  };
  return { state: field, view: viewOf(field) };
}

/**
 * 开放时埋下第一颗。
 * @type {import("../../judge").OnHongbaoOpen}
 */
export function onHongbaoOpen({ params }) {
  return bury(Number(params.max), Number(params.bombs), 1);
}

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit({ input, player, state: kept }, tools) {
  const field = /** @type {Field} */ (kept);
  // 写给提交的这个人：加多少、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const guess = /^\d+$/.test(input) ? Number(input) : 0;
  if (guess < field.low || guess > field.high)
    return me({ message: `请猜 ${field.low} 到 ${field.high} 之间的整数` });
  if (guess === field.bomb) {
    // 最后一颗：不用再埋了，奖池也分完了。
    if (field.round >= field.bombs)
      return {
        ...me({
          add: tools.money.even(field.bombs),
          settle: true,
          message: "踩中了最后一颗炸弹！",
          announce: "踩中了最后一颗炸弹",
        }),
        view: {
          summary: `第 ${field.round} 颗炸弹被踩中，红包领完了`,
          data: { ...viewOf(field).data, done: true },
        },
      };
    return {
      ...me({
        add: tools.money.even(field.bombs),
        settle: true,
        message: "踩中了炸弹！",
        announce: `踩中了炸弹，领到一份，第 ${field.round + 1} 颗已经埋好`,
      }),
      ...bury(field.max, field.bombs, field.round + 1),
    };
  }
  const low = guess < field.bomb ? guess + 1 : field.low;
  const high = guess > field.bomb ? guess - 1 : field.high;
  /** @type {Field} */
  const state = { ...field, low, high, guessed: [...field.guessed, guess] };
  return {
    ...me({
      message:
        low === high
          ? `安全！只剩 ${low} 了`
          : `安全！炸弹在 ${low}–${high} 之间`,
      announce: `猜了 ${guess}，安全`,
    }),
    state,
    view: viewOf(state),
  };
}
