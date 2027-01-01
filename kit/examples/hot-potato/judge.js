// 烫手山芋：山芋到了谁手上，谁要在时间到以前扔给别人；没扔出去就炸，扣掉自己
// 待结算的一半，山芋落到下一个人手上。红包结束时，没被炸过的人平分剩下的。
// 配套的网页在 page/index.html。
//
// 用事件处理函数写的（见 AGENTS.md 的“写判定器”），没有自己的后端：
// - onUserJoin 点「开」参加；onUserSubmit 把山芋扔给谁。
// - onUserTimer 每个人自己的倒数，到时间网站自动执行；网站停过机的，先补几分钟。
// - onHongbaoRaise 有人加注，拿着山芋的人各多 1 分钟。
// - onHongbaoEnd 结束时分剩下的。
// 发山芋的规则只写一份（hand），上面几个函数都用它。
// 金额都是整数，单位是分。

const MINUTE = 60_000;
/** 网站停过机，晚了 1 分钟以上才执行到：那段时间谁也扔不出去，从现在起再给 5 分钟。 */
const GRACE = 5;
const late = (at, now) => now - at > MINUTE;

export const meta = {
  name: "烫手山芋",
  description: "山芋在你手上，时间到以前扔给别人；炸了扣一半",
  points: true,
  raise: true,
  // 网页放到静态托管上以后，在这里写它的地址，再写 pageOnly: true，点「开」就直接进网页：
  // page: "https://你的网页地址/",
  // pageOnly: true,
};

export const params = [
  {
    key: "seats",
    label: "最多几个人",
    hint: "奖池的一半按人数平均分，参加就记上；另一半留到最后",
    type: "integer",
    min: 2,
    max: 200,
    default: 20,
  },
  {
    key: "hold",
    label: "几分钟炸",
    hint: "从接到山芋算起，往后取到整分钟",
    type: "integer",
    min: 1,
    max: 1440,
    default: 10,
  },
  {
    key: "potatoes",
    label: "几个山芋",
    type: "integer",
    min: 1,
    max: 5,
    default: 1,
  },
];

export const hongbao = {
  prompt: "扔给谁（用户名）",
  title: "烫手山芋",
  pageAutoOpen: true,
  note: "[打开烫手山芋](#附带网页)\n参加就先记一份。山芋到了你手上，在时间到以前扔给别人；没扔出去就炸，扣掉你待结算的一半。红包结束时，没被炸过的人平分剩下的。",
};

export function explain(params, { total, unit, step }) {
  const each = Math.floor(total / 2 / params.seats) * Number(step);
  const digits = step.split(".")[1]?.length ?? 0;
  return {
    hints: {
      seats: `每人参加就先记 ${each.toFixed(digits)} ${unit}，另一半留到最后分`,
    },
    summary: ["每人要预留 3 条微通知，山芋到了手上就收到私信"],
  };
}

// 共用的 state：{ each, names: { 编号: 昵称 }, holders: { 编号: 几点炸 } }
// 每个人的 state：{ burnt } 被炸过几次
const until = (now, minutes) => Math.ceil(now / MINUTE + minutes) * MINUTE;
const clock = (at) =>
  new Date(at).toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
  });

/** 山芋到这个人手上：定好几点炸，发私信。到截止时间或更晚的定时不会执行。 */
function hand(state, id, at, why, { endsAt }) {
  state.holders[id] = at;
  return {
    id,
    timers: { potato: at },
    message:
      at < endsAt
        ? `${why}，${clock(at)} 以前扔给别人，不然会炸`
        : `${why}，红包快结束了，来不及炸，放心拿着`,
    notify: true,
  };
}

/** 网页要画的：谁拿着、几点炸。 */
const shown = (state) => {
  const holders = Object.entries(state.holders).map(([id, at]) => ({
    id: Number(id),
    at,
  }));
  return {
    summary:
      holders.length === 0
        ? "等人来接山芋"
        : `山芋在 ${holders.map(({ id }) => state.names[id]).join("、")} 手上`,
    data: { v: 1, holders },
  };
};

/** @type {import("../../judge").OnHongbaoOpen} */
export function onHongbaoOpen({ params, hongbao }) {
  const state = {
    each: Math.floor(hongbao.total / 2 / params.seats),
    names: {},
    holders: {},
  };
  return { state, view: shown(state), notices: 3 };
}

/** @type {import("../../judge").OnUserJoin} */
export function onUserJoin({ player, params, hongbao, state, now }) {
  const joined = Object.keys(state.names).length;
  if (joined >= params.seats) return { refuse: `${params.seats} 个人满了` };
  state.names[player.id] = player.name;
  // 山芋比人少一个，总有人能接。新来的先拿着。
  const more =
    Object.keys(state.holders).length < Math.min(params.potatoes, joined);
  const mine = more
    ? hand(
        state,
        player.id,
        until(now, params.hold),
        "你一来就接到了山芋",
        hongbao,
      )
    : { id: player.id, message: "参加了，山芋随时会扔到你手上" };
  return {
    state,
    view: shown(state),
    players: [
      {
        ...mine,
        add: state.each,
        state: { burnt: 0 },
        announce: "来了",
        // 只发私信，不执行代码；要玩家自己在网页上打开。
        reminders: [
          {
            key: "end",
            at: hongbao.endsAt - 30 * MINUTE,
            title: "结束前 30 分钟",
            message: "烫手山芋快结束了，回来看看山芋在不在你手上。",
          },
        ],
      },
    ],
  };
}

/** @type {import("../../judge").OnUserSubmit} */
export function onUserSubmit({ player, input, params, hongbao, state, now }) {
  const says = (message) => ({ players: [{ id: player.id, message }] });
  if (!(player.id in state.holders)) return says("山芋不在你手上");
  // 网页交的是编号，手打的可能是昵称。
  const found = Object.keys(state.names).filter(
    (id) => id === input || state.names[id] === input.replace(/^@/, ""),
  );
  if (found.length > 1) return says("有几个人都叫这个昵称，在网页里点头像");
  const to = Number(found[0]);
  if (!to || to === player.id) return says("没有这个人，写别人的昵称");
  if (to in state.holders) return says(`${state.names[to]} 手上已经有一个了`);
  delete state.holders[player.id];
  const next = hand(
    state,
    to,
    until(now, params.hold),
    `${player.name} 把山芋扔给你了`,
    hongbao,
  );
  return {
    state,
    view: shown(state),
    players: [
      {
        id: player.id,
        timers: { potato: null },
        message: `扔给 ${state.names[to]} 了`,
        announce: `把山芋扔给了 ${state.names[to]}`,
      },
      next,
    ],
  };
}

/** @type {import("../../judge").OnUserTimer} */
export function onUserTimer(given, { random }) {
  const { timers, players, params, hongbao, state, now } = given;
  // 一起到时间的，有一个晚了就都多给，不让其中一个先炸
  if (timers.some(({ due }) => late(due[0].at, now))) {
    const at = until(now, GRACE);
    const why = `网站停过机，多给你 ${GRACE} 分钟`;
    const more = ({ player }) => hand(state, player.id, at, why, hongbao);
    return { state, players: timers.map(more), view: shown(state) };
  }
  const writes = [];
  for (const { player } of timers) {
    delete state.holders[player.id];
    writes.push({
      id: player.id,
      add: -Math.ceil(player.pending / 2),
      state: { burnt: player.state.burnt + 1 },
      message: "山芋炸了，扣掉你待结算的一半",
      announce: "手里的山芋炸了",
    });
  }
  // 几个山芋同一分钟炸，一次执行里都落到别人手上；没人能接，就等下一个来的人。
  const burnt = new Set(timers.map(({ player }) => player.id));
  const free = players
    .map(({ id }) => id)
    .filter((id) => !burnt.has(id) && !(id in state.holders));
  for (const id of random.shuffle(free).slice(0, timers.length))
    writes.push(
      hand(state, id, until(now, params.hold), "炸完落到了你手上", hongbao),
    );
  return { state, view: shown(state), players: writes };
}

/** @type {import("../../judge").OnHongbaoRaise} */
export function onHongbaoRaise({ raises, hongbao, state, now }) {
  const [first] = raises;
  const n = raises.length;
  const why = `${first.username}${n > 1 ? ` 等 ${n} 笔` : " "}加注，多给你 ${n} 分钟`;
  const from = (at) => (late(at, now) ? until(now, GRACE) : at);
  return {
    state,
    players: Object.entries(state.holders).map(([id, at]) => ({
      ...hand(state, Number(id), from(at) + n * MINUTE, why, hongbao),
      notify: false,
    })),
    view: shown(state),
  };
}

/** @type {import("../../judge").OnHongbaoEnd} */
export function onHongbaoEnd({ players, hongbao }) {
  const safe = players.filter(({ state }) => state.burnt === 0);
  const winners = safe.length > 0 ? safe : players;
  const each = Math.floor(hongbao.unclaimed / Math.max(winners.length, 1));
  return {
    view: {
      summary: `${players.length} 个人玩，${safe.length} 个一次都没被炸`,
      data: { v: 1, holders: [] },
    },
    players: winners.map(({ id }) => ({
      id,
      add: each,
      message:
        safe.length > 0 ? "一次都没被炸，平分剩下的" : "都被炸过，平分剩下的",
    })),
  };
}
