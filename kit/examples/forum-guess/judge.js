// 帖子里猜数字：开放时抽一个数。玩家先在红包页参加，之后在红包页猜，或者在论坛的
// 帖子里回复“猜 50”都行：机器人后端读到回复，推送给红包站，和自己提交一样判定。
//
// 用事件处理函数写的（见 AGENTS.md 的“写判定器”），带一个后端：
// - 规则只写一份（check），onUserSubmit、onBackendUserEvent、onHongbaoEnd 都用它。
// - onBackendUserEvent = onUserSubmit：帖子里的回复和红包页上的提交用同一份代码。
// - onBackendEvent 收帖子关掉了的消息，结束红包。
// - onHongbaoEnd 到截止时间再问一次后端，有没有赶在截止以前、还没推送过来的回复。
// 后端在 service/，怎么在本机跑见 README.md。

/** 机器人后端的地址：改成你自己的，只写到域名。 */
export const backend = "https://guess.example.com";

/** 只有结束那次要联网；玩家提交时不联网，后端推送才能 10 条一批地执行。 */
export const network = [
  {
    url: "https://guess.example.com/api/",
    token: true,
    only: ["onHongbaoEnd"],
  },
];

export const meta = {
  name: "帖子里猜数字",
  description: "在红包页猜，或者在帖子里回复，猜中的领一份",
  points: true,
};

export const params = [
  {
    key: "max",
    label: "最大的数",
    type: "integer",
    min: 10,
    max: 1000,
    default: 100,
  },
  {
    key: "tries",
    label: "每人猜几次",
    type: "integer",
    min: 1,
    max: 50,
    default: 5,
  },
  {
    key: "winners",
    label: "几个人能领",
    hint: "奖池平均分成这么多份",
    type: "integer",
    min: 1,
    max: 100,
    default: 5,
  },
];

export const hongbao = {
  prompt: "猜一个整数",
  title: "帖子里猜数字",
  note: "先点「开」参加，再在帖子里回复“猜 50”，或者直接在这里猜。",
};

// 共用的 state：{ answer, left } 抽的数、还有几份
// 每个人的 state：{ tries } 猜过几次

/**
 * 规则：player 猜了 input，返回给这个人的那一项。猜中了，state.left 减一。
 * unclaimed 是现在还能分的，最后一份拿走剩下的全部。
 * @returns {import("../../judge").PlayerAnswer}
 */
function check({ player, input, params, state, unclaimed }) {
  const n = Number(input);
  const { id } = player;
  if (!Number.isInteger(n) || n < 1 || n > params.max)
    return { id, message: `猜 1 到 ${params.max} 之间的整数` };
  const { tries } = player.state;
  if (tries >= params.tries) return { id, message: "次数用完了" };
  const mine = { id, state: { tries: tries + 1 } };
  if (n === state.answer) {
    const add = Math.floor(unclaimed / state.left);
    state.left -= 1;
    return {
      ...mine,
      add,
      settle: true,
      message: `猜中了，就是 ${n}`,
      announce: "猜中了",
    };
  }
  const left = params.tries - tries - 1;
  return {
    ...mine,
    message: `${n} ${n > state.answer ? "大" : "小"}了，还能猜 ${left} 次`,
  };
}

const shown = ({ left }) => ({
  summary: left > 0 ? `还有 ${left} 份` : "都被领走了",
});

/** @type {import("../../judge").OnHongbaoOpen} */
export function onHongbaoOpen({ params }, { random }) {
  const state = { answer: random.int(1, params.max), left: params.winners };
  return { state, view: shown(state) };
}

/** @type {import("../../judge").OnUserJoin} */
export function onUserJoin({ player, params }) {
  return {
    players: [
      {
        id: player.id,
        state: { tries: 0 },
        message: `参加了，能猜 ${params.tries} 次，在帖子里回复也算`,
      },
    ],
  };
}

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit({ player, input, params, hongbao, state }) {
  const { unclaimed } = hongbao;
  const mine = check({ player, input, params, state, unclaimed });
  return { state, view: shown(state), players: [mine] };
}

/** 后端替玩家推送来的，和玩家自己提交一样判。要写出来，不写就不收。 */
export const onBackendUserEvent = onUserSubmit;

/** @type {import("../../judge").OnBackendEvent} */
export function onBackendEvent({ event, state }) {
  if (event.type !== "closed") return {};
  return {
    view: { summary: `帖子关了，答案是 ${state.answer}` },
    end: true,
  };
}

/** @type {import("../../judge").OnHongbaoEnd} */
export async function onHongbaoEnd(given) {
  const { params, players, hongbao, state, canRetry } = given;
  // 是哪个红包，后端从请求带的 X-Hb-Token 里读。回答是 { done, guesses: [{ id, input }] }，
  // done 是 false，就是后端还有一次推送没等到结果。
  let late = null;
  try {
    const answer = await fetch("https://guess.example.com/api/late");
    if (answer.ok) late = await answer.json();
  } catch {
    // 连不上、超时：下面过 30 秒再问。
  }
  if (late?.done !== true && canRetry) return { retryAfter: 30 };

  let { unclaimed } = hongbao;
  const waiting = new Map(players.map((player) => [player.id, player]));
  const writes = new Map();
  for (const { id, input } of late?.guesses ?? []) {
    const player = waiting.get(id);
    if (!player || state.left === 0) continue;
    const mine = check({ player, input, params, state, unclaimed });
    unclaimed -= mine.add ?? 0;
    writes.set(id, mine);
    // 一个人可能有好几条：后一条接着前一条的次数算，猜中了就不再看。
    if (mine.settle) waiting.delete(id);
    else waiting.set(id, { ...player, state: mine.state ?? player.state });
  }
  // 问了 3 分钟都没问到：说清楚，免得在帖子里回复过的人不知道为什么没算。
  const unheard = late?.done !== true;
  if (unheard)
    for (const { id } of waiting.values()) {
      const mine = writes.get(id);
      const why = "红包结束时连不上帖子的机器人，最后几条回复可能没算上";
      writes.set(id, {
        ...(mine ?? { id }),
        message: mine?.message ? `${mine.message}。${why}` : why,
      });
    }
  return {
    view: {
      summary: unheard
        ? `答案是 ${state.answer}。最后几条帖子回复可能没算上`
        : `答案是 ${state.answer}`,
    },
    players: [...writes.values()],
  };
}
