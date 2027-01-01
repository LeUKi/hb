// A 红包 whose judge.js is written with hooks, played on this computer
// (docs/judge-hooks-design.md §4): carried forward by runtime/hook-
// scenario.mjs, each run said in a line with what it did under it. npm run
// simulate makes its steps here, npm run page what is clicked.
import {
  closeHookScenario,
  endHookScenario,
  HOOK_LIMITS,
  HOOKS,
  nextTimer,
  raiseHookScenario,
  revealRows,
  runHook,
  startHookScenario,
  TEST_HONGBAO_ID,
} from "../../runtime/index.mjs";
import {
  ENDED,
  moveText,
  openNotices,
  printPublic,
  settledText,
  shownLines,
  viewText,
} from "./telling.mjs";
import {
  failureText,
  hookSlowMs,
  printLogs,
  SLOW_HOOK_NOTE,
  say,
  shortJson,
  shownYuan,
  unloadable,
  whenText,
} from "./words.mjs";

/** Timers run at most this often in one go: every minute for a week is no test. */
export const TIMER_RUNS = 500;

const REFUSED = {
  ended: "红包已经结束了",
  settled: "已结算",
  joined: "已经参加过了",
  "not-joined": "还没参加",
  full: `已经有 ${HOOK_LIMITS.endPeople} 人参加，不收新人了`,
};
const REASONS = { deadline: "到了截止时间", sender: "红包作者提前结束" };
const namesOf = (names) =>
  names.length > 10
    ? `${names.slice(0, 10).join("、")} 等 ${names.length} 人`
    : names.join("、");

/** What sets off a run, in words, before what came of it. */
function causeText(hook, next, due) {
  const { user, input, param, event, raises, reason } = next;
  if (hook === "onHongbaoOpen") return "开放";
  if (hook === "onUserJoin")
    return `${user.username} 参加${param ? `（从 ?p=${param} 来）` : ""}`;
  if (hook === "onUserSubmit")
    return `${user.username}${param ? `（从 ?p=${param} 来）` : ""} 提交 ${JSON.stringify(input)}`;
  if (hook === "onBackendUserEvent")
    return `后端替 ${user.username} 提交 ${JSON.stringify(input)}`;
  if (hook === "onBackendEvent")
    return `后端推送 ${event.type} ${shortJson(event.data, 200)}`;
  if (hook === "onHongbaoRaise")
    return `加注 ${raises.map((one) => `${one.username} ${shownYuan(one.amount)}`).join("、")}`;
  if (hook === "onUserTimer")
    return `玩家定时 ${namesOf(
      due.map(
        ({ person, due: keys }) =>
          `${person.user.username} ${keys.map(({ key }) => key).join("、")}`,
      ),
    )}`;
  return hook === "onHongbaoTimer"
    ? "红包定时"
    : `红包结束（${REASONS[reason]}）`;
}

/** Whether an item says anything about money: one that does not says no line. */
const moves = ({ add, settle }) => add !== 0 || settle;

/** What one person's item wrote besides the money, a line each. */
function printPerson(print, { write, person, move, notices }) {
  const name = person.user.username;
  const line = (text) => say(print, `  ${text}`, "    ");
  const { message } = write;
  if (message !== undefined && !write.notify) line(`告诉 ${name}：${message}`);
  if (write.notify)
    line(
      notices.use(write.id)
        ? `私信 ${name}（微通知还剩 ${notices.left(write.id)} 条）：${message}`
        : `${name} 没有预留的微通知，不发，只在红包页上看得到：${message}`,
    );
  const freed = write.last ? notices.free(write.id) : 0;
  if (freed) line(`以后不再通知 ${name}，没用上的 ${freed} 条恢复可用`);
  if (!write.view.keep) line(`只给 ${name} 看：${viewText(write.view.value)}`);
  if (!write.param.keep)
    line(
      write.param.value === null
        ? `${name} 的链接参数清掉了`
        : `${name} 分享时链接带上 ?p=${write.param.value}`,
    );
  if (person.settled === null) {
    if (write.timers.length > 0)
      line(
        person.timers.length > 0
          ? `${name} 的定时：${person.timers.map(({ key, at }) => `${key} ${whenText(at)}`).join("、")}`
          : `${name} 没有在等的定时了`,
      );
    if (write.reminders !== null)
      line(
        person.reminders.length > 0
          ? `${name} 能打开的提醒：${person.reminders.map(({ title, at }) => `${title} ${whenText(at)}`).join("、")}`
          : `${name} 没有能打开的提醒了`,
      );
    if (move.cut)
      line(
        `${name} 的提醒太多，时间最远的 ${move.cut} 条没留：每人最多 ${HOOK_LIMITS.reminders} 条`,
      );
  }
  if (write.announce !== undefined) line(`动态：${name} ${write.announce}`);
}

/**
 * One played: `scenario` as runtime's, `notices` what each set aside, and
 * how many runs failed. `values` are its params, filled in and checked.
 */
export function openHookGame({ hongbao, seed, values, sandbox, print }) {
  const { declarations } = sandbox;
  const { names } = declarations.hooks;
  const scenario = startHookScenario({
    hooks: names,
    hongbao,
    params: values,
    hongbaoId: TEST_HONGBAO_ID,
    secret: seed,
    declared: declarations.params,
    shown: revealRows(declarations.params, values, null, null).shown,
  });
  const notices = openNotices();
  const game = {
    scenario,
    notices,
    /** Everything run: what it was told and answered (runHook). */
    runs: [],
    /** Each 加注, as a records file says them: `{ at, amount }`. */
    raises: [],
    /** Submissions and pushes that failed. */
    failed: 0,
    slow: false,
    run,
    timersUntil,
    raise,
    end,
    exports: (hook) => names.includes(hook),
  };

  /** Runs `hook` and says how it went; `which` is what its line starts with. */
  async function run(hook, next = {}, which = "") {
    const { user } = next;
    const before = {
      shown: scenario.shown,
      notices: scenario.notices,
      timer: scenario.timer,
    };
    const { due = [] } = nextTimer(scenario, next.at) ?? {};
    const newcomer = user && !scenario.people.has(user.id);
    const cause = causeText(hook, next, due);
    const ran = await runHook(scenario, hook, next, sandbox.hook);
    if ("refused" in ran) {
      print(`${which}${cause}  ${REFUSED[ran.refused] ?? "没有到时间的定时"}`);
      return ran;
    }
    const { answer, reading, ledger, at } = ran;
    const problem =
      "failure" in answer
        ? failureText(answer.failure, answer.detail)
        : "error" in reading
          ? `返回不对：${reading.error.detail}`
          : null;
    const late = "answer" in answer && ran.ms > hookSlowMs(hook);
    game.slow ||= late;
    const self = reading?.self && ledger?.moves[0];
    const settledOf = (id) =>
      ledger.settled.find((person) => person.id === id)?.amount;
    const came = problem
      ? `出错：${problem}`
      : reading.refuse !== null
        ? `不让参加：${reading.refuse}`
        : reading.retryAfter !== null
          ? `${reading.retryAfter} 秒后再执行一次`
          : self && (hook !== "onUserJoin" || moves(self))
            ? moveText(self, settledOf(self.id))
            : "";
    say(
      print,
      `${which}${[`${cause}（${whenText(at)}）`, came, late ? `慢（${ran.ms} 毫秒）` : ""].filter(Boolean).join("  ")}`,
    );
    printLogs(print, answer.logs);
    game.runs.push(ran);
    if (problem) {
      if (HOOKS[hook] === "submit" || hook === "onBackendEvent")
        game.failed += 1;
      return { ...ran, problem };
    }
    if (!ledger) return ran;
    if (newcomer) {
      const reserved = notices.join(user.id, before.notices);
      if (reserved > 0) print(`  预留 ${reserved} 条微通知`);
    }
    const writes = reading.self
      ? [reading.self, ...reading.others]
      : reading.others;
    for (const [index, write] of writes.entries()) {
      const move = ledger.moves[index];
      const person = scenario.people.get(write.id);
      if ((index > 0 || !self) && moves(move))
        say(
          print,
          `  ${move.username}：${moveText(move, settledOf(write.id))}`,
          "    ",
        );
      printPerson(print, { write, person, move, notices });
    }
    if (reading.unsaid > 0)
      say(
        print,
        `  动态一次最多 ${HOOK_LIMITS.announces} 条，后面的 ${reading.unsaid} 条没写进去：人多时挑几条，或者写一条说总数`,
        "    ",
      );
    printPublic(print, { view: reading.view });
    for (const line of shownLines(scenario, before.shown)) print(`  ${line}`);
    if (!scenario.ended && scenario.timer !== before.timer)
      print(
        scenario.timer === null
          ? "  没有在等的红包定时了"
          : `  红包定时：${whenText(scenario.timer)}`,
      );
    if (scenario.notices !== before.notices)
      print(`  新来的人要预留 ${scenario.notices} 条微通知`);
    if (ledger.ended) {
      const moved = new Set(writes.map(({ id }) => id));
      const rest = settledText(
        ledger.settled.filter((person) => !moved.has(person.id)),
      );
      const how = ENDED[ledger.ended];
      const all = rest ? `还没结算的人一起结算：${rest}` : "";
      const said = [how, all].filter(Boolean).join("，");
      if (said) say(print, said);
    }
    return ran;
  }

  /** Every timer due by `at`, in its turn; false when one failed: it pauses. */
  async function timersUntil(at) {
    for (let count = 0; ; count += 1) {
      const due = nextTimer(scenario);
      if (!due || due.at > at) return true;
      if (count === TIMER_RUNS) {
        print(`定时已经执行了 ${TIMER_RUNS} 次，后面的不执行了`);
        scenario.timer = null;
        for (const person of scenario.people.values()) person.timers = [];
        return true;
      }
      const ran = await run(due.hook, { at: due.at });
      if (ran.problem) return stops(ran);
    }
  }
  function stops({ answer }) {
    print(
      sandbox.addresses && !unloadable(answer.failure)
        ? "线上连过网的会再试 5 次，还不行就在这里暂停领取，后面的没跑"
        : "线上红包会在这里暂停领取，后面的没跑",
    );
    return false;
  }

  /** Someone, or several, add to the pool: `[{ id, username, amount }]`. */
  async function raise(raises, { at, fetch } = {}, which = "") {
    for (const { amount } of raises) {
      raiseHookScenario(scenario, amount);
      game.raises.push({ at, amount });
    }
    if (!names.includes("onHongbaoRaise")) {
      print(`${which}${causeText("onHongbaoRaise", { raises })}`);
      return true;
    }
    const ran = await run(
      "onHongbaoRaise",
      { at, fetch, raises: raises.map((one) => ({ ...one, at })) },
      which,
    );
    return ran.problem ? stops(ran) : true;
  }

  /**
   * It is over, by its deadline or its sender: onHongbaoEnd, asked again
   * for as long as it wants to be and may, `answersOf(n)` what the nth has
   * (`{ fetch, events, at }`), `ran` told of each; then everyone is settled.
   */
  async function end(reason, at, { answersOf, ran: told }) {
    const settled = closeHookScenario(scenario, reason, at);
    if (settled) {
      const text = settledText(settled);
      print(
        `红包结束（${REASONS[reason]}）${text ? `，还没结算的人一起结算：${text}` : ""}`,
      );
      return true;
    }
    let now = at;
    for (let count = 0; ; count += 1) {
      const {
        events = [],
        fetch = [],
        at: later,
      } = (await answersOf(count)) ?? {};
      const ran = await run("onHongbaoEnd", {
        at: Math.max(now, later ?? now),
        fetch,
        reason,
        events: events.map((event, index) => ({
          id: event.id ?? `event-${index + 1}`,
          type: event.type,
          at,
          data: event.data ?? null,
        })),
      });
      told?.(ran);
      if (ran.problem) {
        print("线上会马上按已经记下的待结算结算，不再执行 onHongbaoEnd");
        const rest = settledText(endHookScenario(scenario, reason, ran.at));
        if (rest) say(print, `还没结算的人一起结算：${rest}`);
        return false;
      }
      if (ran.ledger) return true;
      now = ran.at + ran.reading.retryAfter * 1000;
    }
  }
  return game;
}

/** What was paid out, and what goes back. */
export function printTotals(print, scenario) {
  const { hongbao, paid, claims } = scenario;
  const left = hongbao.total - paid;
  print(
    `发出 ${shownYuan(paid)} / 总奖池 ${shownYuan(hongbao.total)}，${claims.length} 人领到钱${left > 0 ? `，剩下的 ${shownYuan(left)} 退回` : ""}`,
  );
}

/**
 * simulate.json's steps one after another (readHookSimulation), its timers
 * between them as they come due, and its end. `opened` is given the game
 * before anything runs.
 */
export async function playSteps({
  plan,
  seed,
  values,
  sandbox,
  print,
  opened,
}) {
  const { hongbao, steps } = plan;
  const game = openHookGame({ hongbao, seed, values, sandbox, print });
  opened(game);
  const { scenario } = game;
  const stopped = () => ({ stopped: true });
  if (game.exports("onHongbaoOpen")) {
    const ran = await game.run("onHongbaoOpen", { at: hongbao.openedAt });
    if (ran.problem) {
      print("线上红包会开放不了，后面的没跑");
      return stopped();
    }
  }
  const ends = steps.filter(({ hook }) => hook === "onHongbaoEnd");
  for (const [index, step] of steps.entries()) {
    const { hook, at, raise, fetch = [], ...more } = step;
    if (hook === "onHongbaoEnd") break;
    const which = `第 ${index + 1} 步  `;
    if (hook === "onUserTimer" || hook === "onHongbaoTimer") {
      const due = nextTimer(scenario);
      if (due?.hook !== hook) {
        print(`${which}${hook}  没有到时间的定时，没有执行`);
        continue;
      }
      const ran = await game.run(hook, { at: due.at, fetch }, which);
      if (ran.problem) {
        print("线上红包会在这里暂停领取，后面的没跑");
        return stopped();
      }
      continue;
    }
    if (!(await game.timersUntil(at))) return stopped();
    // One written after a timer that came late is no earlier than it.
    if (raise)
      await game.raise([{ id: 0, username: "有人", amount: raise }], { at });
    if (hook === "onHongbaoRaise") {
      if (!(await game.raise(more.raises, { at, fetch }, which)))
        return stopped();
      continue;
    }
    const ran = await game.run(
      hook,
      {
        at,
        fetch,
        ...(HOOKS[hook] === "submit"
          ? {
              user: more.user,
              input: more.input?.trim() ?? "",
              param: more.param ?? null,
              source:
                hook === "onBackendUserEvent"
                  ? "backend"
                  : (more.source ?? "viewer"),
            }
          : {
              event: {
                id: more.event.id ?? `event-${index + 1}`,
                type: more.event.type,
                at,
                data: more.event.data ?? null,
              },
            }),
      },
      which,
    );
    if (ran.answer && unloadable(ran.answer.failure)) {
      print("代码加载不了，后面的没跑");
      return stopped();
    }
  }
  const [first] = ends;
  let reason = "deadline";
  if (first?.reason === "sender") {
    if (!(await game.timersUntil(first.at))) return stopped();
    if (scenario.claims.length > 0 || scenario.pending > 0)
      print(
        "已经有人领取，或者有人有待结算，红包作者不能提前结束，接着等到截止时间",
      );
    else reason = "sender";
  }
  if (reason === "deadline" && !(await game.timersUntil(hongbao.endsAt)))
    return stopped();
  if (!scenario.ended) {
    const at = reason === "sender" ? first.at : hongbao.endsAt;
    if (!(await game.end(reason, at, { answersOf: (n) => ends[n] })))
      game.failed += 1;
  }
  if (game.slow) print(SLOW_HOOK_NOTE);
  if (game.failed > 0)
    print(`出错 ${game.failed} 次：线上连续出错 5 次会暂停领取`);
  printTotals(print, scenario);
  return { stopped: false };
}
