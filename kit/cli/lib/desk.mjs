// What the simulator's 红包 page (page.mjs) is played on, for both ways of
// writing judge.js: the red packet's clock, who may submit now, everyone's
// records and 动态, and all of it as the page's SDK says it. play.mjs and
// hook-play.mjs run the code on it.
import {
  LIMITS,
  raiseScenario,
  TEST_DEFAULTS,
  TEST_HONGBAO_ID,
  unitFieldsOf,
} from "../../runtime/index.mjs";
import { KitError } from "./files.mjs";
import { paramsNow } from "./signer.mjs";
import { shownYuan, whenText, yuan } from "./words.mjs";

/** 模拟器里发红包的人。 */
export const AUTHOR = "红包作者";

/** 模拟器里的头像：按名字定一个颜色，写名字的第一个字（SVG 的 data 地址，网页当头像地址用）。 */
export function avatarOf(/** @type {string} */ name) {
  let hue = 0;
  for (const char of name) hue = (hue * 31 + (char.codePointAt(0) ?? 0)) % 360;
  const initial = ([...name][0] ?? "?").replace(
    /[&<>"]/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue} 55% 52%)"/><text x="32" y="43" font-size="30" font-family="sans-serif" text-anchor="middle" fill="#fff">${initial}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The viewer who has not signed in. */
export const GUEST = "没登录";
const FIRST_PERSON = 10001;
const PAGE_SIZE = 20;

export const iso = (ms) => new Date(ms).toISOString();
const characters = (text) => [...text].length;

/** An amount with its sign as the site writes it: "0.50", "-0.20". */
export const signedYuan = (amount) =>
  `${amount < 0 ? "-" : ""}${yuan(Math.abs(amount))}`;

/**
 * What one judgment moved for one person (`settled`: what they were
 * settled with, if they were), as `hb.submit()` and `hb.mine()` say it.
 */
export const movedOf = (move, settled) => ({
  added: signedYuan(move.after - move.before),
  pending: yuan(settled === undefined ? move.after : 0),
  settled: settled !== undefined,
});

/** The input as the site takes it: one line, ends trimmed, 1–200 字. */
function inputProblem(input) {
  const text = input.trim();
  if (/[\r\n]/.test(text)) return "只能输入一行";
  if (characters(text) < 1 || characters(text) > LIMITS.inputCharacters)
    return `请输入 1–${LIMITS.inputCharacters} 个字`;
  return null;
}

/**
 * A 红包 to be played on this computer: `scenario` as the runtime carries it
 * forward, `unclaimed()` what of its pool nobody has yet, `next()` what runs
 * by itself next (`{ at, text }`, null for nothing), `joins` whether 参加
 * comes first.
 */
export function openDesk({
  plan,
  params,
  sandbox,
  hostUrl,
  cooldown,
  print,
  scenario,
  unclaimed,
  next,
  joins = false,
}) {
  const { title } = plan.hongbao;
  /** Its 加注 (meta.raise), oldest first; null for a judge without it. */
  const raises = sandbox.declarations.meta?.raise === true ? [] : null;
  const started = Date.now();
  const desk = {
    scenario,
    viewAt: plan.hongbao.openedAt,
    announcements: [],
    /** Everyone's records, oldest first: a submission, or what moved them. */
    judgments: [],
    judged: 0,
    /** What ran by itself, in words, oldest first: `{ n, text }`. */
    wakes: [],
    /** One of those failed: the site pauses the 红包 (docs/judge-wake-design.md §2.7). */
    paused: false,
    raises,
    /** Who submitted last when (this computer's clock). */
    last: new Map(),
    /** 快进到截止 moves the clock on by this much. */
    skipped: 0,
    /**
     * How far the red packet's clock is from this computer's: simulate.json's
     * now, moving on. The page and the simulator share this computer's
     * clock, so hb.now() is Date.now() and this, as the site's is
     * calibrated to its server.
     */
    offset: () => plan.now - started + desk.skipped,
    /** The red packet's clock now. */
    clock: () => Date.now() + desk.offset(),
    /** The clock no earlier than `at`: a submission with a time of its own. */
    until: (at) => {
      desk.skipped += Math.max(0, at - desk.clock());
    },
    ended: () => scenario.ended || desk.clock() >= plan.hongbao.endsAt,
  };

  const viewOf = () =>
    scenario.view === null
      ? null
      : {
          summary: scenario.view.summary ?? null,
          data: scenario.view.data ?? null,
          at: iso(desk.viewAt),
        };

  desk.state = () => {
    const ended = desk.ended();
    const waiting = next();
    return {
      hongbao: {
        id: TEST_HONGBAO_ID,
        sender: { name: AUTHOR, avatar: avatarOf(AUTHOR) },
        title,
        url: hostUrl,
        code: true,
        joins,
        status: ended ? "ended" : "active",
        endedByCode: scenario.ended,
        ...unitFieldsOf(plan.hongbao.points),
        // No shares from protocol 5: what is left unclaimed instead.
        shares: null,
        pool: yuan(scenario.hongbao.total),
        raised: yuan(scenario.hongbao.raised ?? 0),
        unclaimed: yuan(unclaimed()),
        deadlineAt: iso(plan.hongbao.endsAt),
        judged: desk.judged,
        params: paramsNow({
          declarations: sandbox.declarations.params,
          values: params,
          ended,
          shown: scenario.shown,
        }),
        // Those shown only in part (docs/judge-wake-design.md §7.1).
        ...(scenario.shown && !ended
          ? { partialParams: Object.keys(scenario.shown) }
          : {}),
      },
      view: viewOf(),
      // Newest first, as the 红包 page shows them.
      announcements: [...desk.announcements].reverse().slice(0, 20),
      paid: yuan(scenario.paid),
      /** What runs by itself next, those that ran, and whether one failed. */
      wake: waiting && {
        at: waiting.at,
        text: `${waiting.text}：${whenText(waiting.at)}`,
      },
      wakes: desk.wakes,
      paused: desk.paused,
      /** The red packet's clock now (simulate.json's now, moving on). */
      now: desk.clock(),
      /** And how far it is from this computer's, for hb.now(). */
      clock: desk.offset(),
      /** How it ended: judge (its code), empty (the pool taken), deadline. */
      endedBy: scenario.ended
        ? (scenario.endedBy ?? null)
        : ended
          ? "deadline"
          : null,
      /** Everyone settled so far, in the order they were. */
      settled: [...scenario.people.values()]
        .filter((person) => person.settled !== null)
        .map((person) => ({
          name: person.user.username,
          amount: yuan(person.settled),
        })),
    };
  };

  /** 加注: `amount` more in its pool from the next judgment on. */
  desk.raise = (who, amount, add = raiseScenario) => {
    if (!raises)
      throw new KitError("判定器的 meta 里没写 raise: true，不能加注");
    if (desk.ended()) throw new KitError("红包已经结束，不能加注");
    add(scenario, amount);
    raises.push({ n: raises.length + 1, who, amount, at: desk.clock() });
    return `${who} 加注了 ${shownYuan(amount)}，奖池现在 ${shownYuan(scenario.hongbao.total)}`;
  };

  /** What ran by itself, to the log here and in the simulator. */
  desk.tell = (text, n = desk.wakes.length + 1) => {
    desk.wakes.push({ n, text });
    print(text);
  };

  /** A line of 动态, under this person's name. */
  desk.announce = (who, at, text) =>
    desk.announcements.push({
      n: desk.announcements.length,
      at: iso(at),
      user: { name: who, avatar: null },
      text,
    });

  /** submission.user.id: the same whoever asks. */
  const personId = (who) => {
    const index = plan.people.indexOf(who);
    return FIRST_PERSON + (index < 0 ? plan.people.length : index);
  };
  desk.userOf = (who) => ({
    id: personId(who),
    username: who,
    name: who,
    avatar: avatarOf(who),
    level: TEST_DEFAULTS.user.level,
  });
  desk.personOf = (who) =>
    [...scenario.people.values()].find((item) => item.user.username === who);

  /**
   * Why the site would not take this from them now, as `hb.submit()` gets it
   * and as the log says it; null when it would, and then they wait.
   * `input` null is 参加, with nothing typed.
   */
  desk.refusal = (who, input) => {
    const what = input === null ? "参加" : `提交 ${JSON.stringify(input)}`;
    const refuse = (result, why) => ({
      result: { judged: false, ...result },
      line: `${who === GUEST ? "没登录的人" : `${who} `}${what}：${why}`,
    });
    if (who === GUEST)
      return refuse(
        { reason: "login" },
        "网页拿到 login（网站上这时会弹出登录卡片）",
      );
    const problem = input === null ? null : inputProblem(input);
    if (problem)
      return refuse(
        { reason: "invalid_input", message: problem },
        `输入不合规则（${problem}）`,
      );
    const since = Date.now() - (desk.last.get(who) ?? 0);
    if (cooldown > 0 && since < cooldown * 1000) {
      const seconds = Math.ceil((cooldown * 1000 - since) / 1000);
      return refuse(
        { reason: "cooldown", seconds },
        `冷却中，还要等 ${seconds} 秒`,
      );
    }
    if (desk.paused)
      return refuse({ reason: "paused" }, "定时更新时出错，红包暂停领取");
    if (desk.clock() >= plan.hongbao.endsAt)
      return refuse({ reason: "ended" }, "红包已到截止时间");
    desk.last.set(who, Date.now());
    return null;
  };

  // One at a time, as the site judges a 红包's submissions: two at once both
  // started from the same state, and the later one's write lost the other's
  // (2026-11-02, two players digging at once).
  let line = Promise.resolve();
  desk.inTurn = (act) => {
    const turn = line.then(act);
    line = turn.catch(() => {});
    return turn;
  };

  /** When they may submit again, on the red packet's clock (hb.now()). */
  desk.cooldownUntil = (who) => {
    const last = desk.last.get(who);
    return cooldown > 0 &&
      last !== undefined &&
      last + cooldown * 1000 > Date.now()
      ? last + cooldown * 1000 + desk.offset()
      : null;
  };

  /**
   * hb.people(): everyone judged here, by when they first were. The sender
   * takes part by being named so (AUTHOR) in simulate.json.
   */
  desk.people = () => {
    const judged = desk.judgments.filter((item) => item.input !== undefined);
    return [...new Set(judged.map((item) => item.who))].map((who) => ({
      id: personId(who),
      name: who,
      avatar: avatarOf(who),
      ...(who === AUTHOR ? { sender: true } : {}),
    }));
  };

  /** hb.mine(): theirs, the newest first. */
  desk.mine = (who, from) => {
    if (who === GUEST) return null;
    const all = desk.judgments.filter((item) => item.who === who).reverse();
    const start = Number(from ?? 0) || 0;
    return {
      total: all.length,
      items: all
        .slice(start, start + PAGE_SIZE)
        .map(({ who: _who, ...item }) => item),
      next: start + PAGE_SIZE < all.length ? String(start + PAGE_SIZE) : null,
    };
  };
  return desk;
}
