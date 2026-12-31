// A 红包 played in the simulator by a judge.js that exports judge(): opened
// (setup), each submission judged and each wake() run once the clock is at
// its time (runtime/scenario.mjs), on the desk of desk.mjs. hook-play.mjs is
// the same for one written with hooks.
import {
  endScenario,
  judgeNext,
  linkOf,
  unclaimedOf,
  wakeNext,
} from "../../runtime/index.mjs";
import { GUEST, iso, movedOf, openDesk } from "./desk.mjs";
import { KitError } from "./files.mjs";
import {
  asked,
  NO_WAKE,
  openWith,
  outcome,
  paidNow,
  printLedger,
  printWake,
  scenarioOf,
  standing,
  WAKES,
  WAKES_STOPPED,
  wakeStops,
} from "./simulate.mjs";
import { openNotices, shownLines } from "./telling.mjs";
import { failureText, say, shownYuan, unitNow, yuan } from "./words.mjs";

/** What one judgment settled this person with, if it did. */
const settledIn = (judged, id) =>
  judged.ledger.settled.find((person) => person.id === id)?.amount;

/** What `hb.submit()` gets back, from what npm run simulate reads of it. */
function resultOf(judged) {
  if ("refused" in judged)
    return {
      judged: false,
      reason: judged.refused === "settled" ? "already_claimed" : "ended",
    };
  if ("failure" in judged.answer || "error" in judged.reading)
    return { judged: false, reason: "judge_failed" };
  const { reading } = judged;
  const [self] = judged.ledger.moves;
  const said = {
    ...(reading.message ? { reply: reading.message } : {}),
    ...movedOf(self, settledIn(judged, self.id)),
  };
  const paid = paidNow(judged);
  return paid !== null
    ? {
        judged: true,
        claimed: true,
        amount: yuan(paid),
        unit: unitNow(),
        ...said,
      }
    : { judged: true, claimed: false, ...said };
}

/**
 * The 红包 played here: opened (setup) and played again from the start on
 * 重新开始. Each judgment's line, and each wake()'s, as npm run simulate
 * prints it; `print` gets a wake()'s as it runs.
 */
export async function openGame({
  sandbox,
  plan,
  params,
  hostUrl,
  cooldown,
  print,
}) {
  const opened = await openWith(sandbox, params, plan.hongbao, plan.seed);
  if (opened && "failure" in opened)
    throw new KitError(
      `setup 出错：${failureText(opened.failure, opened.detail)}`,
    );
  const scenario = scenarioOf({
    hongbao: plan.hongbao,
    seed: plan.seed,
    params,
    opened,
    declarations: sandbox.declarations,
  });
  if (opened?.wakeAt && !sandbox.declarations.wake) print(NO_WAKE);
  for (const line of shownLines(scenario)) print(`开放时${line}`);
  const notices = openNotices();
  const game = openDesk({
    plan,
    params,
    sandbox,
    hostUrl,
    cooldown,
    print,
    scenario,
    unclaimed: () => unclaimedOf(scenario),
    next: () =>
      scenario.wake && {
        at: scenario.wake.dueAt,
        text: `定时更新 · 第 ${scenario.wake.n} 次`,
      },
  });
  const { ended, inTurn, until } = game;

  /** One wake(), at its time: its lines, 我的记录 of those it moved or spoke to. */
  const wakeNow = async () => {
    const { n, dueAt } = scenario.wake;
    const before = standing(scenario);
    const fetch = plan.wakeFetch?.(n);
    const ran = await wakeNext(scenario, { fetch }, sandbox.wake);
    const lines = [];
    const how = { at: dueAt, scenario, notices, before };
    const ok = printWake((line) => lines.push(line), ran, how);
    if (ok) {
      // 我的记录, as the site gives it (apps/api/src/judge/mine.ts): only those
      // it moved or spoke to, what it moved only when it moved something, and
      // never settled: the end of the 红包 settles them, not the wake.
      for (const move of ran.ledger.moves) {
        const moved = move.after !== move.before;
        if (!moved && !move.message) continue;
        game.judgments.push({
          who: move.username,
          n: ran.n,
          at: iso(dueAt),
          wake: true,
          claimed: false,
          ...(move.message ? { reply: move.message } : {}),
          ...(moved ? movedOf(move) : {}),
        });
      }
      if (!ran.reading.view.keep) game.viewAt = dueAt;
    } else {
      game.paused = true;
      lines.push(`${wakeStops(ran, sandbox)}：重新开始再试`);
    }
    game.tell(lines.join("\n"), ran.n);
  };
  /** Every wake() due by now, before anything else happens. */
  const wakeDue = async () => {
    for (
      let ran = 0;
      !game.paused && scenario.wake && scenario.wake.dueAt <= game.clock();
      ran += 1
    ) {
      if (ran === WAKES) {
        game.tell(WAKES_STOPPED, scenario.wake.n);
        scenario.wake = null;
      } else await wakeNow();
    }
  };

  /** 快进到截止: the clock to the deadline, everyone left settled then. */
  const endNow = async () => {
    until(plan.hongbao.endsAt);
    await wakeDue();
    if (scenario.ended) return [];
    return endScenario(scenario, "deadline", plan.hongbao.endsAt).map(
      (person) => `${person.username} ${shownYuan(person.amount)}`,
    );
  };

  const submitNow = async (who, input, param) => {
    const refused = game.refusal(who, input);
    if (refused) return refused;
    const at = game.clock();
    const user = game.userOf(who);
    // Set aside as they first submit; here everyone has enough, so
    // hb.submit() never asks.
    const reserved = scenario.ended
      ? 0
      : notices.join(user.id, asked(scenario));
    const judged = await judgeNext(
      scenario,
      // 链接参数: the ?p= of their 红包 page, as the site passes it on.
      { user, input: input.trim(), at, fetch: [], param: linkOf(param) },
      sandbox.run,
    );
    const lines = [];
    const print = (line) => lines.push(line);
    say(
      print,
      `${who}  ${JSON.stringify(input.trim())}  ${outcome(judged)}`,
      "  ",
    );
    if (reserved > 0) say(print, `  预留 ${reserved} 条微通知`, "    ");
    const result = resultOf(judged);
    if (result.judged) {
      game.judged += 1;
      const { reading } = judged;
      printLedger(print, judged);
      const paid = paidNow(judged);
      const [self, ...others] = judged.ledger.moves;
      const n =
        game.judgments.filter(
          (item) => item.who === who && !item.by && !item.wake,
        ).length + 1;
      game.judgments.push({
        who,
        n,
        at: iso(at),
        input: input.trim(),
        claimed: paid !== null,
        ...(paid !== null ? { amount: yuan(paid) } : {}),
        ...(reading.message ? { reply: reading.message } : {}),
        ...movedOf(self, settledIn(judged, self.id)),
      });
      // 我的记录: those its others moved see whose judgment it was.
      for (const move of others) {
        const settled = settledIn(judged, move.id);
        game.judgments.push({
          who: move.username,
          n,
          at: iso(at),
          by: who,
          claimed: Boolean(settled),
          ...(settled ? { amount: yuan(settled) } : {}),
          ...(move.message ? { reply: move.message } : {}),
          ...movedOf(move, settled),
        });
      }
      if (reading.view && !reading.view.keep) game.viewAt = at;
      if (reading.announce !== undefined)
        game.announce(who, at, reading.announce);
    }
    return {
      result,
      line: lines.join("\n"),
      logs: "answer" in judged ? (judged.answer.logs ?? []) : [],
    };
  };
  game.submit = (who, input, param = null) =>
    inTurn(async () => {
      await wakeDue();
      return submitNow(who, input, param);
    });
  game.end = () => inTurn(endNow);
  /** The 红包 as it is now, any wake() due run first. */
  game.catchUp = () => inTurn(wakeDue);
  /** 跳到下一次: the clock to the next wake()'s time, and that wake() run. */
  game.jump = () =>
    inTurn(async () => {
      await wakeDue();
      if (game.paused)
        throw new KitError("定时更新时出错，红包暂停了：重新开始再试");
      if (!scenario.wake) throw new KitError("没有等着的定时更新");
      until(scenario.wake.dueAt);
      await wakeDue();
    });

  /**
   * What the last wake() told this person, when they have submitted nothing
   * since: the 红包 page says it in place of their older player.view.summary
   * (standing.said on the site), which no wake() can write.
   */
  const saidTo = (who) => {
    const last = game.judgments.findLast(
      (item) => item.who === who && (item.input !== undefined || item.wake),
    );
    return last?.wake ? (last.reply ?? null) : null;
  };

  /** Whether a 定时更新 to come may tell this person anything (hb.me().notices). */
  const hears = (person) =>
    !ended() &&
    !game.paused &&
    person.settled === null &&
    scenario.wake !== null &&
    notices.hears(person.user.id, scenario.notices);

  /** hb.reserve(), once agreed to: here everyone has enough. */
  game.reserve = (who, count) => {
    const person = game.personOf(who);
    if (!person || !hears(person)) return null;
    return notices.reserve(person.user.id, count);
  };

  /**
   * hb.me()'s part of protocol 5 and hb.myView(): this person's 待结算,
   * whether they were settled and with what, and what only they see.
   */
  game.me = (who) => {
    if (who === GUEST) return null;
    const person = game.personOf(who);
    const cooldownUntil = game.cooldownUntil(who);
    if (!person)
      return {
        pending: null,
        settled: null,
        myView: null,
        param: null,
        notices: null,
        cooldownUntil,
      };
    const said = saidTo(who);
    return {
      cooldownUntil,
      ...(said ? { said } : {}),
      /** 微通知 they have set aside for this 红包; null when none is to come. */
      notices: hears(person) ? notices.left(person.user.id) : null,
      // What the judge wrote as their player.param: 分享 carries it.
      param: person.param ?? null,
      pending: yuan(person.pending),
      settled: person.settled === null ? null : yuan(person.settled),
      myView: person.view
        ? {
            summary: person.view.summary ?? null,
            data: person.view.data ?? null,
          }
        : null,
    };
  };

  return game;
}
