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
// (docs/judge-page-design.md §2).
import { resolve } from "node:path";
import {
  checkSource,
  endScenario,
  judgeNext,
  pageOf,
  paramValues,
  setupSeed,
  sha256Text,
  startScenario,
  TEST_HONGBAO_ID,
  unclaimedOf,
  unitFieldsOf,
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
  printLogs,
  SLOW_NOTE,
  say,
  shortJson,
  shownYuan,
  unloadable,
} from "./words.mjs";

const HEX64 = /^[0-9a-f]{64}$/;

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
  const { title, total, count, minEach } = hongbao;
  const opened = await sandbox.setup(
    params.values,
    { title, total, count, minEach, ...unitFieldsOf(hongbao.points) },
    { now: hongbao.openedAt, seed: setupSeed(TEST_HONGBAO_ID, seed) },
  );
  if (opened && "failure" in opened) {
    say(print, `✗ setup 出错：${failureText(opened.failure, opened.detail)}`);
    printLogs(print, opened.logs);
    print("线上红包会开放不了，模拟没跑");
    await close();
    return { exitCode: 1 };
  }
  if (opened && declarations.setup) {
    print("开放时 setup");
    printLogs(print, opened.logs);
    printPublic(print, opened);
  }
  const scenario = startScenario({
    hongbao,
    hongbaoId: TEST_HONGBAO_ID,
    secret: seed,
    params: params.values,
    ...(opened && !opened.state.keep ? { state: opened.state.value } : {}),
    ...(opened && !opened.view.keep ? { view: opened.view.value } : {}),
  });
  for (const line of localAddressLines(declarations.params, params.values))
    print(line);
  info = () =>
    localInfo({
      code,
      declarations: declarations.params,
      values: params.values,
      ended: false,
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
  let failed = 0;
  let slow = false;
  try {
    for (const [index, submission] of submissions.entries()) {
      const result = await judgeNext(scenario, submission, sandbox.run);
      judged.push({ ...submission, ...result });
      // A timeout says so already; slow is for answers that came.
      const late =
        "answer" in result && "verdict" in result.answer && isSlow(result.ms);
      slow ||= late;
      say(
        print,
        `第 ${index + 1} 次  ${submission.who}${submission.param ? `（从 ?p=${submission.param} 来）` : ""}  ${JSON.stringify(submission.input)}  ${outcome(result)}${late ? `  慢（${result.ms} 毫秒）` : ""}`,
      );
      if ("answer" in result) printLogs(print, result.answer.logs);
      if ("refused" in result) continue;
      if ("failure" in result.answer || "error" in result.reading) failed += 1;
      else {
        printPublic(print, result.reading);
        printLedger(print, result);
      }
      if ("failure" in result.answer && unloadable(result.answer.failure)) {
        if (index < submissions.length - 1)
          print("代码加载不了，后面的提交没跑");
        break;
      }
    }
  } finally {
    await close();
  }
  if (slow) print(SLOW_NOTE);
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
    exitCode: failed > 0 ? 1 : 0,
    simulation: {
      hongbao,
      hongbaoId: TEST_HONGBAO_ID,
      seed,
      // 协议第四版: what setup() answered, when judge.js has one.
      ...(opened && declarations.setup
        ? { setup: { state: opened.state, view: opened.view } }
        : {}),
      judged,
    },
  };
}
