// What /help/code shows as code. The same as in kit/AGENTS.md, but for its
// `@type` lines, or checked with tests of its own, as the site would on 部署
// (scripts/test/judge-manual.test.ts).

/** The examples that are AGENTS.md's, by the name they are marked with there. */
export const manualExamples = {
  最短的一份: `export function onUserSubmit({ input, player }, tools) {
  // 写给提交的这个人：加多少（分）、结不结算、回复什么
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  if (input !== "芝麻开门") return me({ message: "口令不对，再试试" });
  return me({ add: tools.money.even(10), settle: true, message: "对了！" });
}`,
  最短的一份的测试: `{
  "$schema": "./tests.hooks.schema.json",
  "tests": [
    {
      "name": "说对了，领十分之一",
      "who": "小明",
      "input": "芝麻开门",
      "expect": { "player": { "settled": 1000, "message": "对了！" } }
    },
    {
      "name": "说错了不结算，再说一次就领到",
      "steps": [
        { "who": "小明", "input": "开门", "expect": { "player": { "settled": null } } },
        { "who": "小明", "input": "芝麻开门", "expect": { "player": { "settled": 1000 } } }
      ]
    }
  ]
}`,
  每人三次: `export function onUserSubmit({ player }, tools) {
  const tries = player.state?.tries ?? 3;
  const prize = tools.random.pick([0, 0, 20, 50, -10]);
  const left = tries - 1;
  const said = prize > 0 ? \`刮到 \${tools.money.format(prize)}\` : prize < 0 ? "踩雷，扣 0.10" : "谢谢参与";
  return {
    players: [
      {
        id: player.id,
        add: prize,
        settle: left === 0,
        state: { tries: left },
        view: { summary: \`还剩 \${left} 次机会\` },
        message: said,
      },
    ],
  };
}`,
  两人一桌: `export function onUserSubmit({ player, state }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const waiting = state?.waiting;
  if (!waiting) return { ...me({ message: "等另一个人" }), state: { waiting: player.id } };
  if (waiting === player.id) return me({ message: "还在等另一个人" });
  const both = { add: 30, settle: true, message: "开桌了" };
  return {
    players: [{ id: player.id, ...both }, { id: waiting, ...both }],
    state: { waiting: null },
  };
}`,
  藏一颗炸弹: `// 1–100 里藏一颗炸弹，大家轮流猜，踩中的拿走整个奖池，红包结束。
export function onHongbaoOpen(input, tools) {
  return {
    state: { bomb: tools.random.int(1, 100), low: 1, high: 100 },
    view: { summary: "安全区间 1–100", data: { low: 1, high: 100 } },
  };
}

export function onUserSubmit({ input, player, state, hongbao }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const guess = Number(input);
  if (!Number.isInteger(guess) || guess < state.low || guess > state.high)
    return me({ message: \`要猜 \${state.low}–\${state.high} 的整数\` });
  if (guess === state.bomb)
    return { ...me({ add: hongbao.unclaimed, announce: "踩中了炸弹" }), end: true };
  const low = guess < state.bomb ? guess + 1 : state.low;
  const high = guess > state.bomb ? guess - 1 : state.high;
  return {
    ...me({ message: "安全", announce: \`猜了 \${guess}，安全\` }),
    state: { ...state, low, high },
    view: { summary: \`安全区间 \${low}–\${high}\`, data: { low, high } },
  };
}`,
  提交时问后端: `// 你自己的后端：token: true，红包站转发时加上 X-Hb-Token
export const network = [{ url: "https://api.example.com/hongbao/", token: true }];

export async function onUserSubmit({ input, player }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  let answer;
  try {
    const response = await fetch("https://api.example.com/hongbao/check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: player.id, input }),
    });
    if (!response.ok) return me({ message: "服务器忙，稍后再试" });
    answer = await response.json();
  } catch {
    // 超时、连不上、返回的不是 JSON：接住，不加钱；没接住就算出错
    return me({ message: "服务器忙，稍后再试" });
  }
  return answer.right
    ? me({ add: answer.amount, settle: true, message: answer.say })
    : me({ message: answer.say });
}`,
};

/** 定时、微通知、先公开前几行 */
export const ROUNDS_EXAMPLE = `// 猜多数：每回合 10 分钟，选 A 或 B，人多的一边每人加 0.50。题目到那回合才公开。
const ROUND = 10 * 60_000;
export const params = [
  {
    key: "rounds", label: "回合", type: "table", maxRows: 10, revealAtEnd: true,
    columns: [{ key: "question", label: "题目", type: "text", maxLength: 40 }],
  },
];

// 私信里的时间，按北京时间
const clock = (at) => new Date(at + 8 * 3_600_000).toISOString().slice(11, 16);

/** 开始一回合：定下揭晓的时间，公开这一回合的题目 */
const start = (round, from, total, people) => {
  const at = Math.ceil((from + ROUND) / 60_000) * 60_000;
  return {
    state: { round, people },
    view: { summary: \`第 \${round} 回合，\${clock(at)} 揭晓\`, data: { round, at } },
    reveal: { rounds: round },
    timer: at,
    notices: total - round + 1, // 以后新来的人，还会通知几次
  };
};

export function onHongbaoOpen({ now, params }) {
  return start(1, now, params.rounds.length, 0);
}

export function onUserJoin({ player, state }) {
  // 揭晓时一次最多改 500 人
  if (state.people === 500) return { refuse: "人满了" };
  return {
    state: { ...state, people: state.people + 1 },
    players: [{ id: player.id, message: \`参加了，第 \${state.round} 回合选 A 还是 B？\` }],
  };
}

export function onUserSubmit({ input, player, state }) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  if (input !== "A" && input !== "B") return me({ message: "请写 A 或 B" });
  return me({
    state: { round: state.round, pick: input },
    message: \`第 \${state.round} 回合选了 \${input}，揭晓以前能改\`,
  });
}

export function onHongbaoTimer({ state: { round, people }, params, now, hongbao, players }) {
  const side = (pick) =>
    players.filter(({ state }) => state?.round === round && state.pick === pick);
  const [a, b] = [side("A"), side("B")];
  const won = a.length > b.length ? a : b.length > a.length ? b : [];
  // 奖池快没了：不够每人 0.50 就平分剩下的
  const add = Math.min(50, Math.floor(hongbao.unclaimed / (won.length || 1)));
  const total = params.rounds.length;
  // 题目出完了、下一回合来不及在截止以前揭晓、剩下不到 0.50，就到这里结束
  const last =
    round === total ||
    now + ROUND >= hongbao.endsAt ||
    hongbao.unclaimed - add * won.length < 50;
  const next = last ? { end: true } : start(round + 1, now, total, people);
  const then = last
    ? "红包结束了"
    : \`第 \${round + 1} 回合 \${clock(next.timer)} 前选：\${params.rounds[round].question}\`;
  return {
    ...next,
    players: players.map((one) => {
      const mine = won.includes(one);
      return {
        id: one.id,
        add: mine ? add : 0,
        // 先写这个人怎么样了，再写几点以前要做什么，最后写结果
        message: \`\${mine ? \`你选对了，加 \${(add / 100).toFixed(2)}\` : "你没选对"}。\${then}。上回合 A \${a.length} 人，B \${b.length} 人\`,
        notify: true,
      };
    }),
  };
}`;

/** 红包结束时 */
export const END_EXAMPLE = `// 签到：参加就算，红包结束时来过的人平分奖池。
export function onUserJoin({ player }) {
  return {
    players: [{ id: player.id, message: "签到了，红包结束时平分奖池", announce: "签到了" }],
  };
}

export function onHongbaoEnd({ players, hongbao }) {
  // 除不尽的几分退给发红包的人
  const add = Math.floor(hongbao.unclaimed / Math.max(players.length, 1));
  return {
    players: players.map(({ id }) => ({ id, add, message: \`\${players.length} 个人平分\` })),
    view: { summary: \`\${players.length} 个人签到，平分了奖池\` },
  };
}`;

/** 参数 */
export const PARAMS_EXAMPLE = `export const meta = { name: "猜数字", description: "猜 1 到最大之间的数，猜中的领一份" };

export const params = [
  { key: "max", label: "最大", type: "integer", min: 2, max: 1000, default: 100 },
  { key: "answer", label: "答案", type: "integer", revealAtEnd: true },
  { key: "tries", label: "每人最多猜几次", type: "integer", min: 1, max: 10, default: 5 },
  { key: "winners", label: "几个人能领", hint: "奖池按这么多份平均分", type: "integer", min: 1, max: 100, default: 5 },
];

export const hongbao = { total: { default: 2000 }, prompt: "猜一个整数" };

export function check(params) {
  return params.answer < 1 || params.answer > params.max
    ? [{ key: "answer", message: "答案要在 1 到最大之间" }]
    : [];
}

export function onUserSubmit({ input, player, params }, tools) {
  const me = (item) => ({ players: [{ id: player.id, ...item }] });
  const guess = Number(input);
  if (!Number.isInteger(guess) || guess < 1 || guess > params.max)
    return me({ message: \`要猜 1–\${params.max} 的整数\` });
  if (guess === params.answer)
    return me({ add: tools.money.even(params.winners), settle: true, message: "猜中了" });
  const hint = guess < params.answer ? "小了" : "大了";
  const tries = (player.state?.tries ?? 0) + 1;
  if (tries < params.tries) return me({ state: { tries }, message: hint });
  return me({ settle: true, message: \`\${hint}，次数用完了\` });
}`;
