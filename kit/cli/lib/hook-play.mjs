// A 红包 played in the simulator by a judge.js written with hooks: its runs
// as npm run simulate makes them (hook-game.mjs), on the desk of desk.mjs.
// 参加, what people submit, timers and reminders at their time, what its
// backend pushes (POST /api/hongbao/test/events, as the site takes it) and
// its end.
import {
  hookUnclaimed,
  linkOf,
  nextTimer,
  raiseHookScenario,
} from "../../runtime/index.mjs";
import { GUEST, iso, movedOf, openDesk } from "./desk.mjs";
import { KitError } from "./files.mjs";
import { openHookGame, TIMER_RUNS } from "./hook-game.mjs";
import { unitNow, whenText, yuan } from "./words.mjs";

/** Between two tries of onHongbaoEnd against a backend that is there (--live). */
const RETRY_MS = 2_000;

/** What a run nobody submitted for is called, as on the site (judge-runs.ts). */
const RUNS = {
  onHongbaoTimer: "定时更新",
  onUserTimer: "定时更新",
  onHongbaoRaise: "加注后更新",
  onHongbaoEnd: "结束时更新",
  onBackendEvent: "由后端更新",
};

/** hb.submit()'s reasons for what the runtime would not run. */
const REFUSED = {
  ended: "ended",
  settled: "already_claimed",
  joined: "already_joined",
  "not-joined": "not_joined",
  full: "refused",
};

export async function openHookPlay({
  sandbox,
  plan,
  params,
  hostUrl,
  cooldown,
  live,
  print,
}) {
  /** What the run under way said, a line each. */
  let lines = [];
  const game = openHookGame({
    hongbao: plan.hongbao,
    seed: plan.seed,
    values: params,
    sandbox,
    print: (line) => lines.push(line),
  });
  const { scenario, notices } = game;
  const said = () => {
    const text = lines.join("\n");
    lines = [];
    return text;
  };
  /** The reminders each has turned on, by key (hb.remind()). */
  const reminding = new Map();
  const isOn = (id, key) => reminding.get(id)?.has(key) === true;

  /** The first reminder to come, of those not told yet. */
  const nextReminder = () => {
    let first = null;
    if (!scenario.ended && !scenario.ending)
      // Each has theirs soonest first.
      for (const person of scenario.people.values())
        if (
          person.reminders[0] &&
          (!first || person.reminders[0].at < first.at)
        )
          first = { at: person.reminders[0].at, person };
    if (!first) return null;
    const [reminder] = first.person.reminders;
    return {
      ...first,
      reminder,
      on: isOn(first.person.user.id, reminder.key),
    };
  };
  const TIMERS = {
    onHongbaoTimer: () => "红包定时",
    onUserTimer: ({ due }) =>
      `${due[0].person.user.username}${due.length > 1 ? ` 等 ${due.length} 人` : ""}的定时`,
  };

  const desk = openDesk({
    plan,
    params,
    sandbox,
    hostUrl,
    cooldown,
    print,
    scenario,
    unclaimed: () => hookUnclaimed(scenario),
    joins: game.exports("onUserJoin"),
    next: () => {
      const timer = nextTimer(scenario);
      const found = nextReminder();
      return found?.on && (!timer || found.at <= timer.at)
        ? {
            at: found.at,
            text: `${found.person.user.username} 打开的提醒「${found.reminder.title}」`,
          }
        : timer && { at: timer.at, text: TIMERS[timer.hook](timer) };
    },
  });

  /** 我的记录 of those a run moved or spoke to, their own first. */
  const record = ({ hook, at, input, reading, ledger }) => {
    const self = reading.self !== null;
    const by = self ? input.player.username : null;
    const n = self ? input.player.attempts + 1 : scenario.runs;
    const writes = self ? [reading.self, ...reading.others] : reading.others;
    for (const [index, write] of writes.entries()) {
      const move = ledger.moves[index];
      const own = self && index === 0;
      const settled = ledger.settled.find(
        (person) => person.id === write.id,
      )?.amount;
      const moved = move.after !== move.before || write.settle;
      if (write.announce !== undefined)
        desk.announce(move.username, at, write.announce);
      if (!own && !moved && !write.message) continue;
      desk.judgments.push({
        who: move.username,
        n,
        at: iso(at),
        ...(own
          ? {
              // Typed; nothing for their 参加.
              input: input.input ?? "",
              ...(hook === "onBackendUserEvent" ? { source: "backend" } : {}),
            }
          : self
            ? { by }
            : { wake: true, run: RUNS[hook] }),
        claimed: Boolean(write.settle && settled),
        ...(write.settle && settled ? { amount: yuan(settled) } : {}),
        ...(write.message ? { reply: write.message } : {}),
        ...(own || moved
          ? movedOf(move, write.settle ? settled : undefined)
          : {}),
      });
    }
    if (self) desk.judged += 1;
    if (!reading.view.keep) desk.viewAt = at;
  };
  /** Runs it, and keeps what it did. */
  const run = async (hook, next) => {
    const ran = await game.run(hook, next);
    if (ran.ledger) record(ran);
    return ran;
  };
  const stop = () => {
    desk.paused = true;
    lines.push("线上红包会在这里暂停领取：重新开始再试");
  };

  if (game.exports("onHongbaoOpen")) {
    const ran = await run("onHongbaoOpen", { at: plan.hongbao.openedAt });
    const text = said();
    if (ran.problem) throw new KitError(`onHongbaoOpen 出错：${ran.problem}`);
    print(text);
  }

  /** One reminder at its time: told when it is turned on, gone either way. */
  const remindNow = ({ person, reminder, on }) => {
    const { id, username } = person.user;
    person.reminders = person.reminders.filter((one) => one !== reminder);
    if (!on) return;
    reminding.get(id).delete(reminder.key);
    desk.tell(
      notices.use(id)
        ? `提醒 ${username}（${whenText(reminder.at)}，微通知还剩 ${notices.left(id)} 条）：${reminder.message}`
        : `${username} 打开了提醒「${reminder.title}」，可是没有预留的微通知，不发`,
    );
  };

  const endNow = async () => {
    const at = plan.hongbao.endsAt;
    const ends = plan.steps.filter(({ hook }) => hook === "onHongbaoEnd");
    await game.end("deadline", at, {
      answersOf: async (n) => {
        if (live && n > 0)
          await new Promise((done) => setTimeout(done, RETRY_MS));
        return live ? {} : (ends[n] ?? {});
      },
      ran: (ran) => ran.ledger && record(ran),
    });
    desk.tell(said());
  };

  /** Everything due by now, in its turn, before anything else happens. */
  const catchUp = async () => {
    for (let count = 0; !desk.paused; ) {
      const timer = nextTimer(scenario, desk.clock());
      const reminder = nextReminder();
      const first =
        reminder && (!timer || reminder.at <= timer.at) ? reminder : timer;
      if (!first || first.at > desk.clock()) break;
      if (first === reminder) {
        remindNow(reminder);
        continue;
      }
      if (count === TIMER_RUNS) {
        desk.paused = true;
        lines.push(
          `定时已经执行了 ${TIMER_RUNS} 次，后面的不执行了：重新开始再试`,
        );
      } else {
        count += 1;
        const ran = await run(first.hook, { at: first.at });
        if (ran.problem) stop();
      }
      desk.tell(said());
    }
    if (!desk.paused && !scenario.ended && desk.clock() >= plan.hongbao.endsAt)
      await endNow();
  };

  /** What `hb.submit()` and `hb.join()` get back. */
  const resultOf = (ran) => {
    if ("refused" in ran)
      return { judged: false, reason: REFUSED[ran.refused] };
    if (ran.problem) return { judged: false, reason: "judge_failed" };
    const { reading, ledger } = ran;
    if (reading.refuse !== null)
      return { judged: false, reason: "refused", message: reading.refuse };
    const [move] = ledger.moves;
    const settled = ledger.settled.find(({ id }) => id === move.id)?.amount;
    return {
      judged: true,
      claimed: Boolean(settled),
      ...(settled ? { amount: yuan(settled), unit: unitNow() } : {}),
      ...(reading.self.message ? { reply: reading.self.message } : {}),
      ...movedOf(move, settled),
    };
  };

  /** `input` null: 参加, with nothing typed. */
  const submitNow = async (who, input, param, fetch = []) => {
    const refused = desk.refusal(who, input);
    if (refused) return refused;
    const ran = await run(input === null ? "onUserJoin" : "onUserSubmit", {
      at: desk.clock(),
      user: desk.userOf(who),
      input: input?.trim() ?? "",
      // 链接参数: the ?p= of their 红包 page, as the site passes it on.
      param: linkOf(param),
      source: "viewer",
      fetch,
    });
    return { result: resultOf(ran), line: said() };
  };

  /**
   * Whether they play on, so that a reminder can be turned on; hears()
   * whether anything to come may tell them anything (hb.me().notices).
   */
  const canRemind = (person) =>
    !desk.ended() && !desk.paused && person.settled === null;
  const hears = (person) =>
    canRemind(person) &&
    (person.reminders.length > 0 ||
      notices.hears(person.user.id, scenario.notices));

  const due = (act) =>
    desk.inTurn(async () => {
      await catchUp();
      return act?.();
    });

  const put = desk.raise;
  const raiseNow = (list) =>
    due(async () => {
      const text = list.map(({ username, amount }) =>
        put(username, amount, raiseHookScenario),
      );
      if (game.exports("onHongbaoRaise")) {
        const at = desk.clock();
        const raises = list.map((one) => ({
          id: desk.userOf(one.username).id,
          ...one,
          at,
        }));
        const ran = await run("onHongbaoRaise", { at, raises });
        if (ran.problem) stop();
        text.push(said());
      }
      return text.join("\n");
    });

  return Object.assign(desk, {
    submit: (who, input, param = null, fetch = []) =>
      due(() => submitNow(who, input, param, fetch)),
    join: (who, param = null, fetch = []) =>
      due(() => submitNow(who, null, param, fetch)),
    catchUp: () => due(),
    /** 跳到下一次: the clock to what runs by itself next, and that run. */
    jump: () =>
      due(async () => {
        if (desk.paused)
          throw new KitError("更新红包时出错，红包暂停了：重新开始再试");
        const { wake } = desk.state();
        if (!wake) throw new KitError("没有等着的定时更新");
        desk.until(wake.at);
        await catchUp();
      }),
    /** 快进到截止: its end told as it runs; nobody is left to say. */
    end: () =>
      due(async () => {
        desk.until(plan.hongbao.endsAt);
        await catchUp();
        return [];
      }),
    raise: (who, amount) => raiseNow([{ username: who, amount }]),
    /** Several at once, one onHongbaoRaise for them all, as within a minute. */
    raiseAll: (list) => raiseNow(list),
    reserve: (who, count) => {
      const person = desk.personOf(who);
      return person && hears(person)
        ? notices.reserve(person.user.id, count)
        : null;
    },
    /** hb.reminders(): theirs still to come, the soonest first. */
    reminders: (who) => {
      const person = desk.personOf(who);
      return person && canRemind(person)
        ? person.reminders.map((one) => ({
            ...one,
            on: isOn(person.user.id, one.key),
          }))
        : [];
    },
    /**
     * hb.remind(): `{ saved, on }`, why not, or `{ need, kept, keys }`: how
     * many 微通知 it takes in all, to be asked for first (`reserve`), and for
     * which, the soonest first. Those of several that are gone are left out.
     */
    remind: (who, wanted, on, reserve) => {
      const person = desk.personOf(who);
      const { id } = person?.user ?? {};
      const found =
        person?.reminders.filter((one) => wanted.includes(one.key)) ?? [];
      if (person && !canRemind(person))
        return { saved: false, reason: "unavailable" };
      if (!found.length) return { saved: false, reason: "gone" };
      const keys = reminding.get(id) ?? new Set();
      reminding.set(id, keys);
      if (!on) for (const { key } of found) keys.delete(key);
      else {
        const all = new Set([...keys, ...found.map(({ key }) => key)]);
        const need = all.size;
        const kept = notices.left(id);
        if (kept < need && !reserve)
          return {
            need,
            kept,
            title: wanted.length > 1 ? null : found[0].title,
            keys: found.map(({ key }) => key).filter((key) => !keys.has(key)),
          };
        notices.reserve(id, need);
        for (const key of all) keys.add(key);
      }
      return { saved: true, on };
    },
    me: (who) => {
      if (who === GUEST) return null;
      const person = desk.personOf(who);
      const last = desk.judgments.findLast(
        (item) => item.who === who && (item.input !== undefined || item.wake),
      );
      return {
        cooldownUntil: desk.cooldownUntil(who),
        ...(last?.wake && last.reply ? { said: last.reply } : {}),
        joined: Boolean(person),
        /** 微通知 they have set aside for this 红包; null when none is to come. */
        notices: person && hears(person) ? notices.left(person.user.id) : null,
        // What the judge wrote as their player.param: 分享 carries it.
        param: person?.param ?? null,
        pending: person ? yuan(person.pending) : null,
        settled:
          person && person.settled !== null ? yuan(person.settled) : null,
        timers: person ? person.timers.map(({ key, at }) => ({ key, at })) : [],
        myView: person?.view
          ? {
              summary: person.view.summary ?? null,
              data: person.view.data ?? null,
            }
          : null,
      };
    },
    /** What a backend pushed (backend-push.mjs), run at once. */
    push: (event, fetch = []) =>
      due(async () => {
        if (desk.paused || desk.ended()) return { stopped: true };
        const at = desk.clock();
        const step = async (hook, next) => {
          const ran = await run(hook, { at, fetch, ...next });
          // Its own problem stops nothing here: the site waits for five.
          print(said());
          return ran;
        };
        if (!event.users)
          return {
            run: await step("onBackendEvent", {
              event: { id: event.id, type: event.type, at, data: event.data },
            }),
          };
        const results = [];
        for (const [index, { id, input }] of event.users.entries()) {
          const standing = scenario.people.get(id);
          if (!standing) results.push({ index, id, result: "not_joined" });
          else if (standing.settled !== null)
            results.push({ index, id, result: "settled" });
          else if (scenario.ended)
            results.push({ index, id, result: "skipped" });
          else {
            const ran = await step("onBackendUserEvent", {
              user: standing.user,
              input,
              param: null,
              source: "backend",
            });
            results.push({
              index,
              id,
              ran,
              result: ran.problem ? "failed" : "done",
            });
          }
        }
        return { results };
      }),
  });
}
