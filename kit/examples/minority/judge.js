// 少数决：每回合二选一，选到人少的一边才安全。每人两条命，活到最后的分最终奖。
// 定时更新、微通知、结束前保密和先公开前几行都用上了；一步步怎么想的，看 AGENTS.md 的“回合制、能跨天的玩法”。

export const meta = {
  name: "少数决",
  description:
    "每回合二选一，人少的一边安全；活到最后的人分走大奖。每回合的结果用微通知私信你。",
  sealed: true,
};

export const hongbao = {
  deadline: { value: 7, unit: "days" },
  prompt: "发回合数加 A 或 B，比如 1A，选好就算报名",
  note: "每回合二选一，选到人少的一边才安全。选到人多的一边、或者没来，掉一条命；命掉光就出局。活到最后的人平分最终奖。\n一回合揭晓，下一回合同时开始，每回合的结果用微通知私信你。选的是哪边，揭晓以前不公开，红包站也不给红包作者看；可以放话说自己选哪边，真假随你。\n小奖先记在你的待结算里，红包结束时和最终奖一起发，中途出局也不收回。",
};

const round = {
  at: null,
  question: null,
  background: null,
  a: null,
  b: null,
  prize: null,
};

export const params = [
  {
    key: "rounds",
    type: "table",
    label: "回合",
    hint: "上一回合揭晓，下一回合就开始；到那回合才公开",
    revealAtEnd: true,
    minRows: 2,
    maxRows: 10,
    default: [round, round, round, round],
    columns: [
      { key: "at", type: "time", label: "揭晓时间" },
      { key: "question", type: "text", label: "题目", maxLength: 40 },
      {
        key: "background",
        type: "textarea",
        label: "背景故事",
        maxLength: 300,
        required: false,
      },
      { key: "a", type: "text", label: "选项 A", maxLength: 14 },
      { key: "b", type: "text", label: "选项 B", maxLength: 14 },
      {
        key: "prize",
        type: "money",
        label: "小奖（不填按比例）",
        required: false,
      },
    ],
  },
  {
    key: "lives",
    type: "integer",
    label: "几条命",
    hint: "选到人多的一边、或者没来，掉一条",
    min: 1,
    max: 5,
    default: 2,
  },
  {
    key: "join",
    type: "integer",
    label: "前几回合能加入",
    hint: "第 1 回合以后加入的只有一条命",
    min: 1,
    max: 9,
    default: 2,
  },
  {
    key: "finalists",
    type: "integer",
    label: "终局人数",
    hint: "不能再加入以后，活着的人不超过它就直接发最终奖",
    min: 1,
    max: 50,
    default: 2,
  },
  {
    key: "percent",
    type: "integer",
    label: "每回合小奖占百分之几",
    hint: "总金额的百分之几，选对的人平分；200 人以上建议填 0，都留给最终奖",
    min: 0,
    max: 10,
    default: 3,
  },
];

const MINUTE = 60_000;
/** 两次揭晓至少隔这么久：几百人的微通知要发几分钟。 */
const GAP = 10 * MINUTE;
/** 站点停过机，揭晓晚了 1 分钟以上，就再给大家 5 分钟。 */
const GRACE = 5 * MINUTE;
/** 最后一回合揭晓以后，至少再留这么久才截止。 */
const TAIL = 60 * MINUTE;
const MOST_PEOPLE = 500;
const SIDES = ["", "A", "B"];
/** 一个人的一回合记成一个数字 0–8：选的 × 3 + 放的话，0 是没有，1 是 A，2 是 B。 */
const turn = (choice, claim) =>
  String(SIDES.indexOf(choice ?? "") * 3 + SIDES.indexOf(claim ?? ""));

/** 每人分到的不到一个最小单位就不发，零头也一样，都留给最终奖。 */
const prizeOf = (round, { percent }, total) =>
  round.prize ?? Math.floor((total * percent) / 100);
const prizesOf = (params, total) =>
  params.rounds.reduce((sum, round) => sum + prizeOf(round, params, total), 0);

export function check(params, { openedAt, endsAt, total }) {
  const problems = [];
  const bad = (message) => problems.push({ key: "rounds", message });
  let last = openedAt;
  params.rounds.forEach((round, index) => {
    if (round.at < last + GAP)
      bad(
        `第 ${index + 1} 回合的揭晓时间要比${index ? "上一回合" : "开放"}晚至少 ${GAP / MINUTE} 分钟`,
      );
    last = round.at;
  });
  if (last > endsAt - TAIL)
    bad(`最后一回合要在截止前至少 ${TAIL / MINUTE} 分钟揭晓`);
  if (prizesOf(params, total) >= total) bad("小奖加起来要比总金额少");
  if (params.join >= params.rounds.length)
    problems.push({ key: "join", message: "最后一回合不能再让人加入" });
  return problems;
}

export function explain(params, { total }) {
  const prizes = prizesOf(params, total);
  const share = Math.round((1 - prizes / total) * 100);
  return {
    summary: [
      `一共 ${params.rounds.length} 回合，每人要预留 ${params.rounds.length} 条微通知`,
      // 小奖写多了，check() 会说；那时算不出最终奖。
      ...(prizes < total
        ? [`最终奖约占总金额的 ${share}%，活到最后的人平分`]
        : []),
      // 假玩家模拟出来的，只是建议。
      params.lives === 1
        ? "1 条命淘汰得快：300 人玩 4 回合，最后大约剩 10 人"
        : "人多就多写几回合：20 人左右 4 回合，100 人 6 回合，300 人 8 回合",
    ],
  };
}

const clock = (at) => {
  const seconds = Math.floor((at + 8 * 60 * MINUTE) / 1000);
  const day = new Date(seconds * 1000);
  const two = (value) => String(value).padStart(2, "0");
  return `${day.getUTCMonth() + 1}月${day.getUTCDate()}日 ${two(day.getUTCHours())}:${two(day.getUTCMinutes())}`;
};

const pick = (n, { a, b }) => `发 ${n}A 选“${a}”，发 ${n}B 选“${b}”`;

const livingIn = (state) =>
  Object.keys(state.people).filter((id) => state.people[id].lives > 0);

/**
 * 所有人都看得到的：选了哪边的只有已经揭晓的回合。题目、背景故事和选项不抄在这里，
 * 网页从 params.rounds 读：用 reveal 公开到现在这一回合。每个人自己每回合选的、放的话和
 * 得的小奖（past[].prize，选对了才有），网页都能从这里算出来；他一共领到多少看 hb.me()，
 * 自己是哪一个看只给他看的数据里的 id。
 */
function show(state, params) {
  // 提前结束时后面还有没玩的回合。
  const now = state.final ? undefined : params.rounds[state.round];
  const alive = livingIn(state).length;
  const n = state.round + 1;
  // 最后一回合都出局了，最终奖由那回合开始时还活着的人平分。
  const last = !alive && state.final?.people;
  return {
    summary: now
      ? `第 ${n}/${params.rounds.length} 回合，选人少的一边才安全：${now.question} ${pick(n, now)}，${clock(state.at)} 揭晓${state.moved === state.round ? "（推迟了）" : ""}。${alive ? `现在 ${alive} 人在玩` : "等你来"}${state.round >= params.join ? "，不能再加入了" : ""}`
      : last
        ? `结束了，剩下的 ${last} 人一起出局，平分最终奖`
        : `结束了，${alive} 人走到最后`,
    data: {
      v: 1,
      round: state.round,
      times: params.rounds.map((round) => round.at),
      at: now ? state.at : null,
      // 站点停过机、或者那时领取暂停着，这回合推迟了。
      ...(now && state.moved === state.round ? { moved: true } : {}),
      past: state.past,
      final: state.final ?? null,
      // 每人一段“编号:每回合一个数字（见 turn）,这回合放的话（0–2）,还剩几条命,这回合选没选
      // （0、1，不说选了哪边）”，用 ; 隔开：
      // 500 人、10 回合也在 16 KB 以内
      people: Object.entries(state.people)
        .map(
          ([id, one]) =>
            `${id}:${one.history},${SIDES.indexOf(one.claim ?? "")},${one.lives},${one.chosen ? 1 : 0}`,
        )
        .join(";"),
    },
  };
}

export function setup(params, { openedAt }) {
  // 定时开放的红包可能晚几分钟才开，第 1 回合也要留够时间。
  const planned = params.rounds[0].at;
  const short = openedAt + GAP - planned > MINUTE;
  const state = {
    round: 0,
    at: short ? openedAt + GAP : planned,
    ...(short ? { moved: 0 } : {}),
    people: {},
    past: [],
  };
  return {
    state,
    view: show(state, params),
    wakeAt: state.at,
    notices: params.rounds.length,
    reveal: { rounds: 1 },
  };
}

export function judge({ input, user, state, params }) {
  const n = state.round + 1;
  const now = params.rounds[state.round];
  const me = state.people[user.id];
  // 先说能不能玩：不然他照着提示发对了，才知道来晚了。
  if (!me && state.round >= params.join)
    return { message: "已经不能加入，可以看" };
  // 他又发了点什么，但这回合还没选：给他看的那句还是以前回合的，换成现在的。
  const standing =
    me && !me.chosen
      ? {
          player: {
            view: {
              summary: me.lives > 0 ? `第 ${n} 回合你还没选` : "你已经出局",
              data: { id: user.id, round: state.round, choice: null },
            },
          },
        }
      : {};
  if (me && me.lives <= 0)
    return { ...standing, message: "你已经出局，可以接着看" };
  const said = /^(\d+)\s*(说?)\s*([AB])$/i.exec(input.normalize("NFKC"));
  if (!said)
    return {
      ...standing,
      message: `${pick(n, now)}；想放话就发 ${n}说A`,
    };
  if (Number(said[1]) !== n)
    return { ...standing, message: `现在是第 ${n} 回合，发 ${n}A 或 ${n}B` };
  const choice = said[3].toUpperCase();

  if (said[2]) {
    if (!me) return { message: "还活着的人才能放话" };
    if (me.claim) return { ...standing, message: "这回合已经放过话了" };
    me.claim = choice;
    return {
      ...standing,
      state,
      view: show(state, params),
      message: `已经告诉大家你选“${choice === "A" ? now.a : now.b}”`,
      announce: `第 ${n} 回合说自己选“${choice === "A" ? now.a : now.b}”`,
    };
  }

  // 选了什么只写进他自己的：揭晓以前谁都看不到。大家只看得到他这回合选了没有，改选不用再写。
  const mine = {
    player: {
      state: { round: state.round, choice },
      view: {
        summary: `第 ${n} 回合你选了“${choice === "A" ? now.a : now.b}”`,
        data: { id: user.id, round: state.round, choice },
      },
    },
    message: `选好了，${clock(state.at)} 揭晓，之前可以改`,
  };
  if (me) {
    if (me.chosen) return mine;
    me.chosen = true;
    return { ...mine, state, view: show(state, params) };
  }
  if (Object.keys(state.people).length >= MOST_PEOPLE)
    return { message: "人满了，可以看", settle: true };
  state.people[user.id] = {
    lives: state.round === 0 ? params.lives : 1,
    history: turn().repeat(state.round),
    chosen: true,
  };
  return { ...mine, state, view: show(state, params) };
}

export function wake({ state, params, hongbao, players, now }, tools) {
  // 站点最晚只在截止前 1 分钟跑，再晚就没有下一次了。
  const lastChance = hongbao.endsAt - MINUTE;
  const late = now - state.at > MINUTE;
  if (late && now + GRACE <= lastChance) {
    state.at = now + GRACE;
    state.moved = state.round;
    return {
      state,
      view: show(state, params),
      wakeAt: state.at,
      // 每个人的那句话里还是原来的时间，也换掉；不发微通知，下次揭晓还要用。
      others: players
        .filter(({ id }) => state.people[id]?.lives > 0)
        .map(({ id, state: his }) => {
          const { a, b } = params.rounds[state.round];
          const chosen =
            his?.round === state.round && (his.choice === "A" ? a : b);
          return {
            id,
            message: `第 ${state.round + 1} 回合推迟到 ${clock(state.at)} 揭晓。${chosen ? `你选的“${chosen}”还算数，之前可以改` : "你还没选，之前都能选"}。`,
          };
        }),
    };
  }

  const n = state.round + 1;
  const round = params.rounds[state.round];
  const choices = new Map(
    players
      .filter((one) => one.state?.round === state.round)
      .map((one) => [String(one.id), one.state.choice]),
  );
  const living = livingIn(state);
  const count = (side) =>
    living.filter((id) => choices.get(id) === side).length;
  const a = count("A");
  const b = count("B");
  // 一样多、或者只有一边有人选：这回合没有输赢，来了的都安全。
  const winner = a === b || !a || !b ? null : a < b ? "A" : "B";
  // 晚得来不及再给大家时间：这回合不算，谁都不掉命，直接结束。
  const safe = new Set(
    late
      ? living
      : living.filter(
          (id) => choices.has(id) && (!winner || choices.get(id) === winner),
        ),
  );
  const prize =
    winner && !late && safe.size
      ? Math.floor(prizeOf(round, params, hongbao.total) / safe.size)
      : 0;

  for (const id of living) {
    const one = state.people[id];
    one.history += turn(choices.get(id), one.claim);
    delete one.claim;
    delete one.chosen;
    if (!safe.has(id)) one.lives -= 1;
  }
  state.past.push({
    // 真的是什么时候揭晓的：站点停过机的话会比原定的晚。
    at: now,
    counts: [a, b, living.length - a - b],
    winner,
    prize,
    ...(late ? { void: true } : {}),
  });
  state.round += 1;

  const left = livingIn(state);
  const done =
    late ||
    now + GAP > lastChance ||
    state.round >= params.rounds.length ||
    // 都出局了：还能加入也不再等人。
    (living.length > 0 && left.length === 0) ||
    (state.round >= params.join && left.length <= params.finalists);
  // 一起出局的：这回合开始时还活着的人分最终奖。
  const heirs = new Set(left.length ? left : living);
  const pool = hongbao.unclaimed - prize * safe.size;
  const final =
    done && heirs.size ? Math.max(0, Math.floor(pool / heirs.size)) : 0;
  if (done) state.final = { prize: final, people: heirs.size };
  const next = done ? null : params.rounds[state.round];
  if (next) state.at = Math.max(next.at, now + GAP);

  // 私信整条最多 200 个字，超过的从后面截掉：先写他怎么样了，再写下一回合几点以前选什么，
  // 两边的人数放最后。都写满，加上 20 个字的用户名也不到 200。怎么交（发 2A 还是 2B）
  // 不写在这里：红包状态里有，见 show()；有附带网页的点一下就行。
  const counts = late
    ? `第 ${n} 回合揭晓太晚，不算。`
    : `${next ? "上回合" : "这回合"}“${round.a}” ${a} 人，“${round.b}” ${b} 人。`;
  const goOn = next
    ? `第 ${n + 1} 回合 ${clock(state.at)} 前选：${next.question}`
    : "";
  // 题目自己带标点就不再加。
  const stop = /[\p{P}\p{S}]$/u.test(goOn) ? "" : "。";
  // 不写单位：从🐟额发的 LDC 红包，这里的单位是 🐟，页面别处写的是 LDC。
  const money = (amount) => tools.money.format(amount);
  const others = living.map((id) => {
    const { lives } = state.people[id];
    const mine = late
      ? "这回合谁都没掉命。"
      : safe.has(id)
        ? prize
          ? `你选对了，得小奖 ${money(prize)}。`
          : winner
            ? "你选对了，安全。"
            : "这回合没有输赢，你安全。"
        : (choices.has(id) ? "你选到人多的一边，" : "你没来，") +
          (lives > 0 ? `掉了一条命，还剩 ${lives} 条。` : "出局了。");
    const message = done
      ? heirs.has(id)
        ? `结束了，你分到最终奖 ${money(final)}。${mine}${left.length ? "" : "剩下的人一起出局，所以平分。"}`
        : `${mine}这一局结束了。`
      : lives > 0
        ? `${mine}${goOn}${stop}`
        : mine;
    return {
      id: Number(id),
      add: (safe.has(id) ? prize : 0) + (done && heirs.has(id) ? final : 0),
      message: message + counts,
      notify: true,
      // 出局了就不再叫他，他多预留的微通知不用等到红包结束。
      ...(!done && lives <= 0 ? { last: true } : {}),
    };
  });
  return {
    state,
    view: show(state, params),
    others,
    ...(done
      ? { end: true, notices: 0 }
      : {
          wakeAt: state.at,
          reveal: { rounds: state.round + 1 },
          notices:
            state.round < params.join ? params.rounds.length - state.round : 0,
        }),
  };
}
