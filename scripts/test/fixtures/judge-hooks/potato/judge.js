// 烫手山芋, as small as the hooks let it: whoever has it when their minute
// is up is out, a raise gives them more, the last ones share the pool.
export const meta = { name: "烫手山芋" };
export const params = [
  {
    key: "hold",
    type: "integer",
    label: "拿几分钟就炸",
    min: 1,
    max: 60,
    default: 3,
  },
];

const MINUTE = 60_000;

export function onHongbaoOpen({ now }) {
  return {
    state: { holder: null, rounds: 0, ids: {} },
    view: { summary: "山芋还没给人" },
    timer: now + 10 * MINUTE,
    notices: 2,
  };
}

/** The potato to them, their minutes counted from now. */
const give = (id, now, minutes) => ({
  id,
  timers: { boom: now + minutes * MINUTE },
  message: "山芋在你手上",
  notify: true,
});

export function onUserJoin({ player, state, now }) {
  return {
    state: { ...state, ids: { ...state.ids, [player.username]: player.id } },
    players: [
      {
        id: player.id,
        add: 100,
        state: { out: false },
        reminders: [
          {
            key: "last",
            at: now + 60 * MINUTE,
            title: "最后一小时",
            message: "山芋快凉了",
          },
        ],
        param: `p${player.id}`,
      },
    ],
  };
}

export function onUserSubmit({ player, input, state, now, params }) {
  const to = state.ids[input];
  if (!to || state.holder !== player.id)
    return { players: [{ id: player.id, message: "山芋不在你手上" }] };
  return {
    state: { ...state, holder: to },
    view: { summary: `山芋在 ${input} 手上` },
    players: [
      { id: player.id, timers: { boom: null }, announce: `扔给了 ${input}` },
      give(to, now, params.hold),
    ],
  };
}

export function onUserTimer({ timers, state }) {
  return {
    state: { ...state, holder: null },
    view: { summary: "炸了" },
    players: timers.map(({ player }) => ({
      id: player.id,
      add: -50,
      state: { out: true },
      view: { data: { out: true } },
      message: "炸了",
      notify: true,
      last: true,
    })),
  };
}

export function onHongbaoTimer({ state, players, now, params }, { random }) {
  const inside = players.filter((player) => !player.state.out);
  if (inside.length < 2) return { end: true };
  const next = random.pick(inside);
  return {
    state: { ...state, holder: next.id, rounds: state.rounds + 1 },
    view: { summary: `第 ${state.rounds + 1} 轮` },
    timer: now + 20 * MINUTE,
    players: [give(next.id, now, params.hold)],
  };
}

export function onHongbaoRaise({ raises, state, players, now, params }) {
  const sum = raises.reduce((total, { amount }) => total + amount, 0);
  if (state.holder === null) return {};
  const holder = players.find(({ id }) => id === state.holder);
  return {
    view: { summary: `${raises[0].username} 加注，多拿一会儿`, data: sum },
    players: [
      {
        id: holder.id,
        timers: { boom: now + (params.hold + raises.length) * MINUTE },
      },
    ],
  };
}

export function onHongbaoEnd({ players, hongbao }) {
  const inside = players.filter((player) => !player.state.out);
  const each = Math.floor(hongbao.unclaimed / Math.max(inside.length, 1));
  return {
    players: inside.map(({ id }) => ({ id, add: each, message: "活到最后" })),
  };
}
