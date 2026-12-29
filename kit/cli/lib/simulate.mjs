// npm run simulate (协议第 5 节, 四个命令的输出): the submissions in
// simulate.json (or a file given) made one after another, carried forward
// as the site does (runtime/scenario.mjs): state, each person's pending and
// own state, and the pool pass on (docs/multi-prize-design.md). One line
// a submission — what it added and the pending after, or what was settled
// — then those it moved besides; at the end, everyone not settled by the
// deadline is, and what was paid out. The seed is fixed, so a file always
// gives the same result; --seed changes it. Requests get the answers each
// submission wrote (`fetch`); --live sends them out from this computer
// (协议第 9 节). From the fourth protocol setup() opens it, and each
// submission says what everyone then sees and its line in 动态
// (docs/judge-page-design.md §2). A wake() waiting runs once a submission
// comes at its time or later, and after the last one until the deadline,
// its 微通知 among the lines (docs/judge-wake-design.md §8).
import { resolve } from "node:path";
import {
  checkSource,
  endScenario,
  judgeNext,
  pageOf,
  paramValues,
  revealRows,
  setupSeed,
  sha256Text,
  startScenario,
  TEST_HONGBAO_ID,
  unclaimedOf,
  unitFieldsOf,
  wakeNext,
} from "../../runtime/index.mjs";
import {
  KitError,
  keyLines,
  localAddressLines,
  localOrigin,
  readLocalKeys,
  readProjectFile,
  readText,
} from "./files.mjs";
import { openSandbox } from "./sandbox.mjs";
import {
  INFO_PATH,
  localInfo,
  localSigner,
  SENDER_ID,
  serveKeys,
} from "./signer.mjs";
import { readSimulation } from "./simulation.mjs";
import {
  amountsIn,
  failureText,
  isSlow,
  isSlowWake,
  printLogs,
  SLOW_NOTE,
  SLOW_WAKE_NOTE,
  say,
  shortJson,
  shownYuan,
  unloadable,
  whenText,
} from "./words.mjs";

const HEX64 = /^[0-9a-f]{64}$/;
/** wake() runs at most this often in one go: every minute for a week is no test. */
export const WAKES = 500;
export const WAKES_STOPPED = `定时更新已经跑了 ${WAKES} 次，后面的不跑了`;

/** `--seed x` or `--seed=x`, `--live`, `--local http://127.0.0.1:8796`, and the file, if one is named. */
function readArgs(args) {
  let seed;
  let file;
  let live = false;
  let local = null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--seed") {
      seed = args[index + 1];
      index += 1;
      if (seed === undefined) throw new KitError("--seed 后面要写一个种子");
    } else if (arg.startsWith("--seed=")) seed = arg.slice("--seed=".length);
    else if (arg === "--live") live = true;
    else if (arg === "--local" || arg.startsWith("--local=")) {
      let value = arg.slice("--local=".length);
      if (arg === "--local") {
        index += 1;
        value = args[index] ?? "";
      }
      local = localOrigin(value);
      live = true;
    } else if (!arg.startsWith("--")) file = arg;
  }
  return { seed, file, live, local };
}

/** A seed as written: 64 hex digits as they are, anything else hashed into one. */
const seedOf = (text) =>
  HEX64.test(text) ? text : sha256Text(`hb.lafi.sh/judge/v1/simulate\n${text}`);

const REFUSED = { ended: "已结束", settled: "已结算" };

/** An amount with its sign: "+0.50", "−0.20". */
const signed = (amount) =>
  `${amount < 0 ? "−" : "+"}${shownYuan(Math.abs(amount))}`;

/**
 * One person's move in words: "+0.50 · 待结算 1.20", "结算 1.20", and
 * why it moved less than the code said.
 */
function moveText(move, settled) {
  const moved = move.after - move.before;
  const parts = moved === 0 ? [] : [signed(moved)];
  if (settled !== undefined)
    parts.push(settled > 0 ? `结算 ${shownYuan(settled)}` : "结算，没有领到");
  else if (moved !== 0 || move.after > 0)
    parts.push(`待结算 ${shownYuan(move.after)}`);
  else parts.push("金额没变");
  const pulled =
    moved === move.add
      ? ""
      : `（代码给 ${signed(move.add)}，${moved > move.add ? "扣到 0 为止" : "奖池不够，只加上这些"}）`;
  return `${parts.join(" · ")}${pulled}`;
}

/** Who was settled with money, in words: "小明 1.20、小红 0.30". */
const settledText = (settled) =>
  settled
    .filter((person) => person.amount > 0)
    .map((person) => `${person.username} ${shownYuan(person.amount)}`)
    .join("、");

const ENDED = {
  judge: "判定器结束了这个红包",
  empty: "奖池占满了，红包结束",
};

/**
 * Under a submission's line: those its others moved, what only one
 * person sees (their own view), and everyone settled as it ended it.
 */
export function printLedger(print, judged) {
  const { ledger, reading } = judged;
  const [self, ...others] = ledger.moves;
  const settledOf = (id) =>
    ledger.settled.find((person) => person.id === id)?.amount;
  const own = (who, { view, param }) => {
    if (!view.keep)
      say(print, `  只给${who}看：${viewText(view.value)}`, "    ");
    if (!param.keep)
      say(
        print,
        param.value === null
          ? `  ${who}的链接参数清掉了`
          : `  ${who}分享时链接带上 ?p=${param.value}`,
        "    ",
      );
  };
  own(self.username, reading.player);
  for (const [index, move] of others.entries()) {
    const told = move.message ? `  判定器对他说：${move.message}` : "";
    say(
      print,
      `  ${move.username}：${moveText(move, settledOf(move.id))}${told}`,
      "    ",
    );
    own(move.username, reading.others[index]);
  }
  printEnded(print, ledger);
}

/** That it ended the 红包, and those settled with it who are not above. */
function printEnded(print, ledger) {
  if (!ledger.ended) return;
  const moved = new Set(ledger.moves.map((move) => move.id));
  const rest = settledText(
    ledger.settled.filter((person) => !moved.has(person.id)),
  );
  say(
    print,
    `${ENDED[ledger.ended]}${rest ? `，还没结算的人一起结算：${rest}` : ""}`,
  );
}

/**
 * The 微通知 each person set aside for this 红包 (docs/judge-wake-design.md
 * §4): as many as it asked for when they were first judged, one used each
 * time it tells them. Here everyone has enough, so nobody is asked.
 */
export function openNotices() {
  const left = new Map();
  /** Told before, and told it was the last (`last`), until told again. */
  const told = new Set();
  const out = new Set();
  return {
    /** Someone about to be judged: what they set aside now, 0 after the first time. */
    join(id, asked) {
      if (left.has(id)) return 0;
      left.set(id, asked);
      return asked;
    },
    /** How many they still have. */
    left: (id) => left.get(id) ?? 0,
    /** One used, when they have one. */
    use(id) {
      told.add(id);
      out.delete(id);
      const has = left.get(id) ?? 0;
      if (has > 0) left.set(id, has - 1);
      return has > 0;
    },
    /** All of theirs good for anything again: how many. */
    free(id) {
      out.add(id);
      const freed = left.get(id) ?? 0;
      left.set(id, 0);
      return freed;
    },
    /** Whether a time to come tells them anything, `asked` of a newcomer. */
    hears: (id, asked) => (asked > 0 || told.has(id)) && !out.has(id),
    /** hb.reserve(): this many in all, never fewer than there are. */
    reserve(id, count) {
      left.set(id, Math.max(left.get(id) ?? 0, count));
      return left.get(id);
    },
  };
}

/** What stands before a wake(), for saying what it changed. */
export const standing = ({ notices, shown }) => ({ notices, shown });

/** Each 结束后公开 param with more rows public than before (§7.1), in words. */
export function shownLines({ shown, params }, before = null) {
  return Object.entries(shown ?? {})
    .filter(([key, { length }]) => length > (before?.[key]?.length ?? 0))
    .map(([key, { length }]) =>
      length === params[key].length
        ? `公开参数 ${key} 的全部 ${length} 行`
        : `公开参数 ${key} 的前 ${length} 行（共 ${params[key].length} 行）`,
    );
}

/** How many a newcomer sets aside: none with no wake() to come, as online. */
export const asked = (scenario) => (scenario.wake ? scenario.notices : 0);

/** What is public and what waits after setup() or a wake(), in a line each. */
export function printWaiting(print, scenario, before) {
  for (const line of shownLines(scenario, before.shown)) print(`  ${line}`);
  if (scenario.wake) print(`  下次定时更新：${whenText(scenario.wake.dueAt)}`);
  if (scenario.wake && scenario.notices !== before.notices)
    print(`  新来的人要预留 ${scenario.notices} 条微通知`);
}

/**
 * What the site does with a wake() that failed (docs/judge-wake-design.md
 * §2.4): one that may have gone online is tried again first.
 */
export const wakeStops = (ran, { addresses }) =>
  addresses && !unloadable(ran.answer.failure)
    ? "线上连过网的会再试 5 次，还不行就在这里暂停领取"
    : "线上红包会在这里暂停领取";

/**
 * One wake() (wakeNext's result) at `at`: its line, those it moved or
 * spoke to, who was told by 微通知 and what, what everyone sees, and when
 * the next is; `before`, how it stood (standing). False when it failed.
 */
export function printWake(print, ran, { at, scenario, notices, before }) {
  const late = "answer" in ran.answer && isSlowWake(ran.ms);
  const failed =
    "failure" in ran.answer
      ? failureText(ran.answer.failure, ran.answer.detail)
      : "error" in ran.reading
        ? `返回不对：${ran.reading.error.detail}`
        : null;
  say(
    print,
    `定时更新 · 第 ${ran.n} 次（${whenText(at)}）${failed ? `  出错：${failed}` : ""}${late ? `  慢（${ran.ms} 毫秒）` : ""}`,
  );
  printLogs(print, ran.answer.logs);
  if (failed) return false;
  const { ledger, reading } = ran;
  printPublic(print, reading);
  for (const move of ledger.moves) {
    const settled = ledger.settled.find((person) => person.id === move.id);
    const told =
      move.message && !move.notify ? `  判定器对他说：${move.message}` : "";
    say(
      print,
      `  ${move.username}：${moveText(move, settled?.amount)}${told}`,
      "    ",
    );
    if (move.notify)
      say(
        print,
        notices.use(move.id)
          ? `  微通知给${move.username}（还剩 ${notices.left(move.id)} 条）：${move.message}`
          : `  ${move.username}没有预留的微通知，不发，只在红包页上看得到：${move.message}`,
        "    ",
      );
    const freed = move.last ? notices.free(move.id) : 0;
    if (freed)
      print(`  以后不再通知${move.username}，没用上的 ${freed} 条恢复可用`);
  }
  printEnded(print, ledger);
  printWaiting(print, scenario, before);
  return true;
}

/** What everyone sees now (协议第四版), in a line. */
function viewText(view) {
  if (view === null) return "清空了";
  const parts = [];
  if (view.summary !== undefined) parts.push(view.summary);
  if (view.data !== undefined) parts.push(`data ${shortJson(view.data, 200)}`);
  return parts.length > 0 ? parts.join("  ") : "空的";
}

/** A view and a line in 动态 it wrote, under the line they belong to. */
export function printPublic(print, { view, announce }) {
  if (view && !view.keep) say(print, `  公开：${viewText(view.value)}`, "    ");
  if (announce !== undefined) say(print, `  动态：${announce}`, "    ");
}

/** What one submission came to, in words (npm run page says the same). */
export function outcome(judged) {
  if ("refused" in judged) return REFUSED[judged.refused];
  const { answer, reading } = judged;
  if ("failure" in answer)
    return `出错：${failureText(answer.failure, answer.detail)}`;
  if ("error" in reading) return `出错：返回不对：${reading.error.detail}`;
  const said = reading.message ? `  代码的回复：${reading.message}` : "";
  const [self] = judged.ledger.moves;
  const settled = judged.ledger.settled.find((person) => person.id === self.id);
  return `${moveText(self, settled?.amount)}${said}`;
}

/** What the one judged was paid by this submission, or null. */
export function paidNow(judged) {
  if (!judged.ledger) return null;
  const [self] = judged.ledger.moves;
  const settled = judged.ledger.settled.find((person) => person.id === self.id);
  return settled && settled.amount > 0 ? settled.amount : null;
}

/**
 * simulate.json's params against what judge.js declares, and its check().
 * An 地址参数 may be the kit's own http://localhost (judge-address §8).
 */
export async function paramsOf(given, hongbao, sandbox) {
  const { declarations } = sandbox;
  const read = paramValues(declarations.params, given, { local: true });
  if ("problems" in read) {
    const [first] = read.problems;
    return {
      problem: `params${first.key ? ` 的 ${first.key}` : ""}：${first.message}`,
    };
  }
  if (!declarations.check) return read;
  const { title, total, count, minEach, openedAt, endsAt } = hongbao;
  const checked = await sandbox.check(read.values, {
    title,
    total,
    count,
    minEach,
    openedAt,
    endsAt,
    ...unitFieldsOf(hongbao.points),
  });
  if ("failure" in checked)
    return {
      problem: `check 出错：${failureText(checked.failure, checked.detail)}`,
    };
  if ("invalid" in checked) return { problem: checked.invalid };
  if (checked.problems.length > 0) {
    const [first] = checked.problems;
    return { problem: `params 没通过 check：${first.key}：${first.message}` };
  }
  return read;
}

/**
 * setup(params, hongbao, tools) at the opening of `hongbao`, as on the site:
 * its answer with `shown`, the rows its reveal makes public (§7.1), or how
 * it failed, naming a param reveal may not among it.
 */
export async function openWith(sandbox, params, hongbao, seed) {
  const { title, total, count, minEach, openedAt, endsAt } = hongbao;
  const opened = await sandbox.setup(
    params,
    {
      title,
      total,
      count,
      minEach,
      openedAt,
      endsAt,
      ...unitFieldsOf(hongbao.points),
    },
    { now: openedAt, seed: setupSeed(TEST_HONGBAO_ID, seed) },
  );
  if (!opened || "failure" in opened) return opened;
  const { params: declared } = sandbox.declarations;
  const { shown, error } = revealRows(declared, params, null, opened.reveal);
  return error
    ? { failure: "invalid", detail: `setup 的 ${error}`, logs: opened.logs }
    : { ...opened, shown };
}

/**
 * The 红包 as setup() left it. Its wakeAt counts only for a code that
 * exports wake (docs/judge-wake-design.md §1).
 */
export function scenarioOf({ hongbao, seed, params, opened, declarations }) {
  return startScenario({
    hongbao,
    hongbaoId: TEST_HONGBAO_ID,
    secret: seed,
    params,
    declared: declarations.params,
    ...(opened && !opened.state.keep ? { state: opened.state.value } : {}),
    ...(opened && !opened.view.keep ? { view: opened.view.value } : {}),
    ...(opened && declarations.wake ? { wakeAt: opened.wakeAt } : {}),
    ...(opened ? { notices: opened.notices, shown: opened.shown } : {}),
  });
}

/** Said when setup() asks for a wake() the code does not export. */
export const NO_WAKE =
  "提醒：setup 写了 wakeAt，judge.js 却没有导出 wake：到了时间不会跑，测试也不会通过";

export async function simulateCommand({
  dir,
  args = [],
  cwd = dir,
  print = console.log,
}) {
  const options = readArgs(args);
  const code = await readProjectFile(dir, "judge.js");
  const problems = checkSource(code);
  if (problems.length > 0) {
    for (const { line, message } of problems)
      print(`✗ judge.js 第 ${line} 行：${message}`);
    print("先改好上面的问题，模拟没跑");
    return { exitCode: 1 };
  }
  const name = options.file ?? "simulate.json";
  const read = readSimulation(
    options.file
      ? await readText(resolve(cwd, options.file), options.file)
      : await readProjectFile(dir, name),
    name,
  );
  if ("problem" in read) {
    print(`✗ ${read.problem}`);
    return { exitCode: 1 };
  }
  const { hongbao, submissions } = read.plan;
  const seed =
    options.seed === undefined ? read.plan.seed : seedOf(options.seed);
  // 三方积分: every amount is so many 最小单位 (hongbao.points.step).
  amountsIn(hongbao.points);
  print(
    `${hongbao.title}：总奖池 ${shownYuan(hongbao.total)}${hongbao.points ? ` ${hongbao.points.unit}（三方积分，最小单位 ${hongbao.points.step}）` : ""}`,
  );
  print(`种子 ${seed}`);

  const keys = options.live ? await readLocalKeys(dir) : {};
  // Going out: X-Hb-Token signed with a key of this run, its public half
  // published while it runs (docs/judge-address-design.md §12.5).
  const signer = options.live ? await localSigner() : null;
  // 红包信息 too (judge-address §13.4), once its params are known; its
  // 奖池还剩 as the run has it when asked.
  let info = () => null;
  const published = signer
    ? await serveKeys(signer, { info: () => info() })
    : null;
  const sandbox = await openSandbox(code, {
    live: options.live,
    local: options.local,
    keys,
    params: read.plan.params,
    token:
      signer && published
        ? { iss: `${published.origin}/judge`, sender: SENDER_ID, ...signer.key }
        : null,
  });
  const close = async () => {
    await sandbox.close();
    await published?.close();
  };
  if ("problems" in sandbox.network) {
    for (const problem of sandbox.network.problems) print(`✗ ${problem}`);
    print("先改好 judge.js 的 network，模拟没跑");
    await close();
    return { exitCode: 1 };
  }
  const { declarations } = sandbox;
  if (options.live)
    for (const line of keyLines(declarations.params, keys, sandbox.values))
      print(line);
  if (declarations.problems.length > 0) {
    for (const problem of declarations.problems) print(`✗ ${problem}`);
    print("先改好上面的问题，模拟没跑");
    await close();
    return { exitCode: 1 };
  }
  if (hongbao.points && declarations.meta?.points !== true) {
    print(
      "✗ hongbao.points（三方积分红包）只能用在 meta 里写了 points: true 的判定器上",
    );
    await close();
    return { exitCode: 1 };
  }
  // 协议第三版: the params, as the site would take them from a sender.
  const params = await paramsOf(read.plan.params, hongbao, sandbox);
  if ("problem" in params) {
    print(`✗ ${params.problem}`);
    await close();
    return { exitCode: 1 };
  }
  // 协议第四版: setup(params, hongbao) opens it, as on the site.
  const opened = await openWith(sandbox, params.values, hongbao, seed);
  if (opened && "failure" in opened) {
    say(print, `✗ setup 出错：${failureText(opened.failure, opened.detail)}`);
    printLogs(print, opened.logs);
    print("线上红包会开放不了，模拟没跑");
    await close();
    return { exitCode: 1 };
  }
  const scenario = scenarioOf({
    hongbao,
    seed,
    params: params.values,
    opened,
    declarations,
  });
  const notices = openNotices();
  if (opened && declarations.setup) {
    print("开放时 setup");
    printLogs(print, opened.logs);
    printPublic(print, opened);
    printWaiting(print, scenario, { notices: 0, shown: null });
    if (opened.wakeAt !== null && !declarations.wake) print(NO_WAKE);
  }
  for (const line of localAddressLines(declarations.params, params.values))
    print(line);
  info = () =>
    localInfo({
      code,
      declarations: declarations.params,
      values: params.values,
      ended: false,
      shown: scenario.shown,
      hongbao,
      unclaimed: unclaimedOf(scenario),
      page: pageOf(declarations.meta, params.values, { local: true }),
    });
  if (published && sandbox.tokened.length > 0)
    print(
      `判定器发给 ${sandbox.tokened.join("、")} 的请求带 X-Hb-Token：iss 是 ${published.origin}/judge，公钥在 ${published.origin}/api/page-identity/keys，sender 是 ${SENDER_ID}；红包信息在 ${published.origin}${INFO_PATH}`,
    );
  if (sandbox.addresses)
    print(
      options.local
        ? `联网：${sandbox.addresses.join("、")}（--local：带 X-Hb-Token 的请求改发到 ${options.local}，路径不变）`
        : options.live
          ? `联网：${sandbox.addresses.join("、")}（--live：从这台电脑真的发出去）`
          : `联网：${sandbox.addresses.join("、")}（请求拿 simulate.json 里写的 fetch 当返回；加 --live 真的发出去）`,
    );
  const judged = [];
  const wakes = [];
  /** How many judgments counted: a wake() ran after these (JudgeRecords). */
  let after = 0;
  let failed = 0;
  let slow = false;
  let slowWake = false;
  let stopped = false;
  /** Every wake() due by `at`; the site pauses a 红包 whose wake() fails. */
  const wakeUntil = async (at) => {
    while (!stopped && scenario.wake && scenario.wake.dueAt <= at) {
      if (wakes.length === WAKES) {
        print(WAKES_STOPPED);
        scenario.wake = null;
        return;
      }
      const { n, dueAt } = scenario.wake;
      const before = standing(scenario);
      const ran = await wakeNext(
        scenario,
        { fetch: read.plan.wakeFetch(n) },
        sandbox.wake,
      );
      wakes.push({ ...ran, after });
      slowWake ||= "answer" in ran.answer && isSlowWake(ran.ms);
      const how = { at: dueAt, scenario, notices, before };
      if (printWake(print, ran, how)) continue;
      print(`${wakeStops(ran, sandbox)}，后面的没跑`);
      stopped = true;
    }
  };
  try {
    for (const [index, submission] of submissions.entries()) {
      await wakeUntil(submission.at);
      if (stopped) break;
      const result = await judgeNext(scenario, submission, sandbox.run);
      judged.push({ ...submission, ...result });
      const reserved =
        "refused" in result
          ? 0
          : notices.join(submission.user.id, asked(scenario));
      // A timeout says so already; slow is for answers that came.
      const late =
        "answer" in result && "verdict" in result.answer && isSlow(result.ms);
      slow ||= late;
      say(
        print,
        `第 ${index + 1} 次  ${submission.who}${submission.param ? `（从 ?p=${submission.param} 来）` : ""}  ${JSON.stringify(submission.input)}  ${outcome(result)}${late ? `  慢（${result.ms} 毫秒）` : ""}`,
      );
      if ("answer" in result) printLogs(print, result.answer.logs);
      if (reserved > 0) print(`  预留 ${reserved} 条微通知`);
      if ("refused" in result) continue;
      if ("failure" in result.answer || "error" in result.reading) failed += 1;
      else {
        after += 1;
        printPublic(print, result.reading);
        printLedger(print, result);
      }
      if ("failure" in result.answer && unloadable(result.answer.failure)) {
        if (index < submissions.length - 1)
          print("代码加载不了，后面的提交没跑");
        stopped = true;
        break;
      }
    }
    await wakeUntil(hongbao.endsAt);
  } finally {
    await close();
  }
  if (slow) print(SLOW_NOTE);
  if (slowWake) print(SLOW_WAKE_NOTE);
  if (failed > 0) print(`出错 ${failed} 次：线上连续出错 5 次会暂停领取`);
  // The deadline: whoever is not settled by then is, as on the site.
  if (!scenario.ended) {
    const settled = settledText(
      endScenario(scenario, "deadline", hongbao.endsAt),
    );
    if (settled) say(print, `到截止时间，还没结算的人一起结算：${settled}`);
  }
  const left = hongbao.total - scenario.paid;
  print(
    `发出 ${shownYuan(scenario.paid)} / 总奖池 ${shownYuan(hongbao.total)}，${scenario.claims.length} 人领到钱${left > 0 ? `，剩下的 ${shownYuan(left)} 退回` : ""}`,
  );
  return {
    exitCode: failed > 0 || stopped ? 1 : 0,
    simulation: {
      hongbao,
      hongbaoId: TEST_HONGBAO_ID,
      seed,
      // 协议第四版: what setup() answered, when judge.js has one.
      ...(opened && declarations.setup
        ? {
            setup: {
              state: opened.state,
              view: opened.view,
              wakeAt: opened.wakeAt,
              notices: opened.notices,
              reveal: opened.reveal,
            },
          }
        : {}),
      judged,
      wakes,
    },
  };
}
