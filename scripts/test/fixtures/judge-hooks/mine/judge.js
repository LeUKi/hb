// A 矿洞 as small as the hooks let it: join, claim what was dug, the backend
// claiming for those who left, closing it, and asking the backend at the end.
export const meta = {
  name: "矿洞试",
  page: "https://mine.example.com/",
  pageOnly: true,
};
export const backend = "https://mine.example.com";
export const network = [
  { url: "https://mine.example.com/", token: true, only: ["onHongbaoEnd"] },
];
export function onUserJoin({ player, state }) {
  const joined = state?.joined ?? 0;
  if (joined >= 3) return { refuse: "人满了" };
  return {
    state: { joined: joined + 1 },
    players: [
      {
        id: player.id,
        message: "进来了",
        timers: { hold: Date.now() + 600_000 },
      },
    ],
    notices: 1,
  };
}
export function onUserSubmit({ player, input, source }) {
  const amount = Number(input);
  if (!Number.isInteger(amount))
    return { players: [{ id: player.id, message: "凭证不对" }] };
  return {
    players: [
      {
        id: player.id,
        add: amount,
        settle: true,
        message: source === "backend" ? "补发到账" : "到账",
      },
    ],
  };
}
export const onBackendUserEvent = onUserSubmit;
export function onUserTimer({ timers }) {
  return {
    players: timers.map(({ player }) => ({
      id: player.id,
      message: "还没动",
      notify: true,
      announce: "睡着了",
    })),
  };
}
export function onBackendEvent({ event, hongbao }) {
  return event.data.total === hongbao.total ? { end: true } : {};
}
export async function onHongbaoEnd({ players, canRetry }) {
  try {
    const answer = await fetch("https://mine.example.com/end");
    if (!answer.ok) throw new Error(`答了 ${answer.status}`);
    const { done, people } = await answer.json();
    if (!done) throw new Error("还没算完");
    return {
      players: players.map(({ id }) =>
        people[id]
          ? { id, add: people[id], message: "收尾到账" }
          : { id, message: "没挖到" },
      ),
    };
  } catch (error) {
    console.log(String(error));
    return canRetry ? { retryAfter: 30 } : {};
  }
}
