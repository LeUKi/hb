// 限时竞猜：一轮押一次大小，到时间掷骰子揭晓（1–3 小，4–6 大），押中的平分这一轮
// 的奖金，最后一轮揭晓后红包结束，大家的待结算一起发。
// - setup() 定下第一轮的时间，judge() 只记下他押了什么，wake() 到时间揭晓、加钱、
//   开下一轮。谁押了什么放在他自己的 state 里，共用的 state 只放第几轮、几个人。
// - 每次揭晓用一条微通知告诉每个人，所以还有几轮就要新来的人预留几条。
// - 下一轮从揭晓时的 now 算起：网站停过机，每一轮也还是这么长，只有最后一轮可能
//   短一点。剩下的时间不够再来一轮，这一轮就是最后一轮，没分出去的奖金都在这一轮分。
// - 结束前保密（sealed）：红包结束前，红包站不给红包作者看谁押了什么。
// 金额都是整数，单位是分。

const MINUTE = 60_000;
/** wake() 一次最多写给 500 个人，所以最多 500 个人玩。 */
const MOST = 500;

export const meta = {
  name: "限时竞猜",
  description: "每轮押大小，到时间掷骰子揭晓，押中的平分这一轮的奖金",
  sealed: true,
  // 每次揭晓都按那时没被占的奖池算：三方积分红包能用，开放以后能加注。
  points: true,
  raise: true,
};

export const params = [
  {
    key: "rounds",
    label: "几轮",
    hint: "奖池按轮平均分，没人押中的留给后面的轮",
    type: "integer",
    min: 1,
    max: 10,
    default: 2,
  },
  {
    key: "minutes",
    label: "一轮几分钟",
    type: "integer",
    min: 1,
    max: 1440,
    default: 10,
  },
];

export const hongbao = {
  prompt: "押大还是押小",
  title: "限时竞猜",
};

/**
 * @typedef {{ rounds: number, minutes: number }} Plan
 * @typedef {{ round: number, at: number, joined: number, picked: number, dice: number[] }} Game
 * @typedef {{ round: number, pick: "大" | "小" }} Pick
 */

/** 私信里的时间，按北京时间：“10月24日 12:20”。 */
function clock(/** @type {number} */ at) {
  const day = new Date(at + 8 * 60 * MINUTE);
  const two = (/** @type {number} */ value) => String(value).padStart(2, "0");
  return `${day.getUTCMonth() + 1}月${day.getUTCDate()}日 ${two(day.getUTCHours())}:${two(day.getUTCMinutes())}`;
}

/** 公开的部分：第几轮、什么时候揭晓、几个人押了、开出过几点。 */
function viewOf(/** @type {Game} */ game, /** @type {number} */ rounds) {
  const { round, at, picked, dice } = game;
  return {
    summary: `第 ${round} 轮，共 ${rounds} 轮 · ${picked} 人押了`,
    data: { round, rounds, at, picked, dice },
  };
}

/**
 * @param {import("../../judge").Params} params
 * @param {import("../../judge").OpeningHongbao} hongbao
 */
export function check(params, hongbao) {
  const { rounds, minutes } = /** @type {Plan} */ (params);
  // 定时更新最晚在截止前 1 分钟。每一轮从上一轮真的揭晓时算起，会一点点往后，多留 1 分钟。
  const last = hongbao.openedAt + rounds * minutes * MINUTE;
  return last > hongbao.endsAt - 2 * MINUTE
    ? [{ key: "minutes", message: "最后一轮至少要在红包截止前 2 分钟揭晓" }]
    : [];
}

/** @type {import("../../judge").Setup} */
export function setup(params, hongbao) {
  const { rounds, minutes } = /** @type {Plan} */ (params);
  const at = hongbao.openedAt + minutes * MINUTE;
  /** @type {Game} */
  const game = { round: 1, at, joined: 0, picked: 0, dice: [] };
  return {
    state: game,
    view: viewOf(game, rounds),
    wakeAt: at,
    notices: rounds,
  };
}

/**
 * @param {import("../../judge").Submission} submission
 * @returns {import("../../judge").Verdict}
 */
export function judge(submission) {
  const { input, params, player } = submission;
  const game = /** @type {Game} */ (submission.state);
  const mine = /** @type {Pick | null} */ (player.state);
  if (input !== "大" && input !== "小") return { message: "请输入“大”或“小”" };
  if (!mine && game.joined >= MOST)
    return { message: `已经有 ${MOST} 个人在玩了` };
  const again = mine?.round === game.round;
  const next = {
    ...game,
    joined: game.joined + (mine ? 0 : 1),
    picked: game.picked + (again ? 0 : 1),
  };
  return {
    message: `第 ${game.round} 轮${again ? "改押" : "押了"}${input}，到时间揭晓`,
    player: { state: { round: game.round, pick: input } },
    state: next,
    view: viewOf(next, Number(params.rounds)),
  };
}

/** @type {import("../../judge").Wake} */
export function wake({ state, params, now, hongbao, players }, tools) {
  const { rounds, minutes } = /** @type {Plan} */ (params);
  const game = /** @type {Game} */ (state);
  const { round } = game;
  // 到点执行最晚在截止前 1 分钟，下一轮不够长就短一点；短到不足 1 分钟就不开了。
  const at = Math.min(now + minutes * MINUTE, hongbao.endsAt - MINUTE);
  const left = at < now + MINUTE ? 0 : rounds - round;
  const dice = tools.random.int(1, 6);
  const answer = dice > 3 ? "大" : "小";
  // 只输错过、没押过的人也在 players 里，他们的 state 是 null。
  const joined = players.filter((one) => one.state !== null);
  const pickOf = (/** @type {import("../../judge").WakePlayer} */ one) => {
    const mine = /** @type {Pick} */ (one.state);
    return mine.round === round ? mine.pick : null;
  };
  const won = joined.filter((one) => pickOf(one) === answer).length;
  const share = won > 0 ? Math.floor(hongbao.unclaimed / (left + 1) / won) : 0;
  // 私信先写他怎么样了，再写几点以前要做什么，最后写这一轮开出几点。
  const then =
    left > 0
      ? `第 ${round + 1} 轮 ${clock(at)} 前押：大还是小？`
      : "红包结束，待结算已经结算。";
  const others = joined.map((one) => {
    const pick = pickOf(one);
    const said =
      pick === answer
        ? `你押中了，加 ${tools.money.format(share)} ${hongbao.unit}`
        : pick
          ? "你没押中"
          : "你这轮没押";
    return {
      id: one.id,
      add: pick === answer ? share : 0,
      message: `${said}。${then}第 ${round} 轮开出 ${dice} 点，是${answer}。`,
      notify: true,
    };
  });
  const thrown = [...game.dice, dice];
  if (left === 0)
    return {
      others,
      view: {
        summary: `${round} 轮都揭晓了，最后一轮是${answer}`,
        data: { round, rounds, at: null, picked: game.picked, dice: thrown },
      },
      end: true,
    };
  /** @type {Game} */
  const next = {
    ...game,
    round: round + 1,
    at,
    picked: 0,
    dice: thrown,
  };
  return {
    state: next,
    view: viewOf(next, rounds),
    others,
    wakeAt: next.at,
    notices: left,
  };
}
