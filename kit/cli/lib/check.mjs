// npm run check (协议第 5 节, 四个命令的输出 and 部署): the rows the site
// shows when it deploys this code, by the same rules: imports, loading,
// the addresses it may ask (network, 第 9 节), tests, each run twice to
// catch true randomness, then the sizes and the fingerprint the site shows
// beside the code. Like a deployment, after a
// timeout it goes on in a new sandbox once; a second one stops the rest.
// Protocol 5 (docs/multi-prize-design.md §3.5): a reminder for each even()
// or lucky() without n, and for share rules that no longer count.
import {
  addressReminders,
  checkSource,
  HOOKS,
  hookReminders,
  hookTestProblems,
  keyLikeParams,
  keyNetworkProblems,
  LIMITS,
  namesHooks,
  namesWakeAt,
  networkParamProblems,
  optionLines,
  paramLine,
  paramValues,
  readHookTests,
  readTests,
  runHookTest,
  runTest,
  secretsInView,
  TEST_DEFAULTS,
  uncountedShares,
  unitFieldsOf,
} from "../../runtime/index.mjs";
import { bytesOf, fingerprintOf, readProjectFile, sizeText } from "./files.mjs";
import { openSandbox, SLOW_MS } from "./sandbox.mjs";
import {
  failureText,
  isSlow,
  isSlowWake,
  say,
  slowLoadNote,
  unloadable,
  WAKE_SLOW_MS,
} from "./words.mjs";

/** The site takes tests.json up to this size (hb's JUDGE_LIMITS.testsBytes). */
export const TESTS_BYTES = 256 * 1024;
/** One new sandbox after a timeout, as a deployment has. */
const TIMEOUTS = 2;

const row = (ok, text) => `${ok ? "✓" : "✗"} ${text}`;
/** What a param is called on the form. */
const labelOf = ({ params }, key) =>
  params.find((item) => item.key === key)?.label ?? key;

/** What readTests or readHookTests read, by how judge.js is written. */
const testsOf = (text, sandbox) =>
  sandbox.style === "hooks"
    ? readHookTests(text, sandbox.declarations.hooks.names)
    : readTests(text);

/**
 * Every test, run twice in the local sandbox: the rows' material. `read` is
 * null for one that names hooks: which it has says how `text` is read.
 */
async function runAll(code, given, text) {
  const sandbox = await openSandbox(code);
  const hooked = sandbox.style === "hooks" || sandbox.style === "mixed";
  // Nothing to read them by, or to run, while what it exports is wrong.
  const read =
    given ??
    (hooked && sandbox.declarations.problems.length > 0
      ? { tests: [] }
      : testsOf(text, sandbox));
  const tests = read.tests ?? [];
  let timeouts = 0;
  let slowest = null;
  let slowestWake = null;
  const run = async (submission, seeds, answers) => {
    const started = Date.now();
    const answer = await sandbox.run(submission, seeds, answers);
    if (answer.failure === "timeout") timeouts += 1;
    else slowest = Math.max(slowest ?? 0, Date.now() - started);
    return answer;
  };
  const wake = async (input, options, answers) => {
    const started = Date.now();
    const answer = await sandbox.wake(input, options, answers);
    if (answer.failure === "timeout") timeouts += 1;
    else slowestWake = Math.max(slowestWake ?? 0, Date.now() - started);
    return answer;
  };
  const setup = async (...asked) => {
    const answer = await sandbox.setup(...asked);
    if (answer.failure === "timeout") timeouts += 1;
    return answer;
  };
  /** A hook's: as a judgment's for a submission, as wake()'s for the rest. */
  const hook = async (name, input, seeds, answers) => {
    const started = Date.now();
    const answer = await sandbox.hook(name, input, seeds, answers);
    const took = Date.now() - started;
    if (answer.failure === "timeout") timeouts += 1;
    else if (HOOKS[name] === "submit") slowest = Math.max(slowest ?? 0, took);
    else slowestWake = Math.max(slowestWake ?? 0, took);
    return answer;
  };
  const results = [];
  const unstable = [];
  /** 协议第四版: secret params a test's view showed, by key. */
  const leaked = new Set();
  let loadProblem = null;
  /** explain() on the default params, when it has one. */
  let explained = null;
  const { network, declarations } = sandbox;
  // 协议第三版: each test's params, held to what is declared and to check().
  const options = {
    twice: true,
    params: declarations.params,
    points: declarations.meta?.points === true,
    raise: declarations.meta?.raise === true,
    ...(declarations.check ? { check: sandbox.check } : {}),
    ...(hooked
      ? { hooks: declarations.hooks.names }
      : {
          ...(declarations.setup ? { setup } : {}),
          ...(declarations.wake ? { wake } : {}),
          namesWakeAt: namesWakeAt(code),
        }),
  };
  try {
    for (const test of tests) {
      if (timeouts >= TIMEOUTS) {
        results.push({
          name: test.name,
          passed: false,
          problem: "前面超时，这条没跑",
        });
        continue;
      }
      const result = hooked
        ? await runHookTest(test, hook, options)
        : await runTest(test, run, options);
      if (result.failure && unloadable(result.failure.kind)) {
        loadProblem = failureText(result.failure.kind, result.failure.detail);
        break;
      }
      results.push({ name: test.name, ...result });
      if (result.unstable) unstable.push(test.name);
      const read = paramValues(declarations.params, test.params);
      if ("values" in read)
        for (const run of result.steps ?? [result])
          for (const key of secretsInView(
            declarations.params,
            read.values,
            run.actual?.view,
            run.actual?.reveal,
          ))
            leaked.add(key);
    }
    // explain() (§3.3): what a sender sees under the form as it starts,
    // the default params on the tests' default 红包.
    if (!loadProblem && declarations.explain) {
      const read = paramValues(declarations.params, {});
      const { title, total, count, minEach } = TEST_DEFAULTS.hongbao;
      explained =
        "values" in read
          ? await sandbox.explain(read.values, {
              title,
              total,
              ...(hooked ? {} : { count, minEach }),
              // As a test's 红包 has them unless it says.
              openedAt: TEST_DEFAULTS.now - 3_600_000,
              endsAt: TEST_DEFAULTS.now + 86_400_000,
              ...unitFieldsOf(null),
            })
          : { skipped: read.problems[0]?.message ?? "" };
    }
  } finally {
    await sandbox.close();
  }
  const loadNote = loadProblem ? null : slowLoadNote(sandbox.loadMs);
  return {
    read,
    hooked,
    bytes: Math.max(0, ...results.map((result) => result.bytes ?? 0)),
    explained,
    results,
    unstable,
    leaked: [...leaked],
    loadProblem,
    slowest,
    slowestWake,
    loadNote,
    network,
    declarations,
  };
}

/**
 * What a 红包 from this judge starts with that its sender would not want
 * by default (docs/kit-guide-design.md §6): 领取前人机验证 on, and with a
 * 附带网页 not opening by itself or its button not on the note's first
 * line. Reminders only: the judge can still be deployed.
 */
export function defaultsReminders({ meta, hongbao, params = [], form = null }) {
  const lines = [];
  if (params.some((item) => item.type === "money") && meta?.points !== true)
    lines.push(
      "有金额参数，没写 meta.points: true，三方积分红包用不了这个判定器。金额都按奖池和参数算、代码里没写死金额的，写上它（见 AGENTS.md 的“三方积分红包”）。",
    );
  // A page of its own to fill them on is there for that many.
  if (params.length > 6 && !form)
    lines.push(
      `参数有 ${params.length} 项，发红包的人不好填。把细的数值合进一个难度预设（choice 选项的 set），只留几个关键开关。`,
    );
  if (hongbao?.humanCheck === true)
    lines.push(
      "hongbao.humanCheck 会让用它发的红包默认打开领取前人机验证，有些网络和浏览器加载不出验证，这些人领不了。红包作者没要求就删掉。",
    );
  if (meta?.page) {
    if (hongbao?.pageAutoOpen !== true)
      lines.push(
        "带了附带网页，没写 hongbao.pageAutoOpen: true。主要在网页里玩的，写上它，进红包页就打开网页。",
      );
    const first = hongbao?.note?.split("\n")[0] ?? null;
    if (first === null)
      lines.push(
        "带了附带网页，没写 hongbao.note。写一段说明，第一行放打开网页的按钮，比如 [打开网页开始玩](#附带网页)。",
      );
    else if (!first.includes("](#附带网页)"))
      lines.push(
        "hongbao.note 的第一行不是打开网页的按钮。把 [文字](#附带网页) 放在第一行：说明长了会折叠，放在后面要点“展开”才看得到。",
      );
  }
  return lines;
}

export async function checkCommand({ dir, print = console.log }) {
  const code = await readProjectFile(dir, "judge.js");
  const testsText = await readProjectFile(dir, "tests.json");
  const fingerprint = fingerprintOf(code);
  const problems = checkSource(code);
  let read =
    bytesOf(testsText) > TESTS_BYTES
      ? { problem: `测试超过 ${TESTS_BYTES / 1024} KB` }
      : namesHooks(code)
        ? null
        : readTests(testsText);

  print(row(problems.length === 0, "import 都在清单里"));
  for (const { line, message } of problems)
    print(`  第 ${line} 行：${message}`);
  let passed = false;
  let unstable = [];
  let leaked = [];
  let slowest = null;
  let slowestWake = null;
  let loadNote = null;
  let shareRules = [];
  let defaults = [];
  let hooked = false;
  if (read && "problem" in read) print(row(false, read.problem));
  else if (problems.length === 0) {
    const all = await runAll(code, read, testsText);
    ({ read, hooked, unstable, leaked, slowest, slowestWake, loadNote } = all);
    const { hooks } = all.declarations;
    print(
      row(
        !all.loadProblem,
        hooked
          ? `代码能加载，导出了 ${hooks.names.join("、") || "……没有事件处理函数"}`
          : "代码能加载、导出了 judge",
      ),
    );
    if (all.loadProblem) say(print, `  ${all.loadProblem}`, "    ");
    else {
      const networkOk = !("problems" in all.network);
      if (!networkOk) {
        print(row(false, "network 写得不对"));
        for (const problem of all.network.problems) print(`  ${problem}`);
      } else if (all.network.list)
        print(
          row(
            true,
            `联网：${all.network.list
              .map((entry, index) => {
                const only = hooks?.only[index];
                const address =
                  typeof entry === "string"
                    ? entry
                    : entry.url
                      ? `${entry.url}（带 X-Hb-Token）`
                      : `发红包的人填的${labelOf(all.declarations, entry.param)}（带 X-Hb-Token）`;
                return only
                  ? `${address}，只有 ${only.join("、")} 能用`
                  : address;
              })
              .join("、")}`,
          ),
        );
      if (hooks?.backend)
        print(
          row(
            true,
            `后端：${
              typeof hooks.backend === "string"
                ? hooks.backend
                : `发红包的人填的${labelOf(all.declarations, hooks.backend.param)}`
            }，能推送事件`,
          ),
        );
      // 协议第三版: meta, params, hongbao and check, and the form drawn
      // from params as the site draws it.
      const declared = all.declarations;
      // 密钥 (docs/judge-key-design.md) go only to an address it lists; a
      // `{ param }` names an 地址参数 (docs/judge-address-design.md §3).
      const network = networkOk ? all.network.list : null;
      const declaredProblems = [
        ...declared.problems,
        ...networkParamProblems(declared.params, network),
        ...keyNetworkProblems(declared.params, network),
      ];
      let declaredOk = declaredProblems.length === 0;
      if (!declaredOk) {
        print(row(false, hooked ? "声明写得不对" : "参数声明写得不对"));
        for (const problem of declaredProblems) print(`  ${problem}`);
      } else {
        const page = declared.meta?.page;
        if (typeof page === "string") print(row(true, `附带网页：${page}`));
        else if (page)
          print(
            row(
              true,
              `附带网页：放在 ${page.param} 填的地址下${page.path ? `的 ${page.path}` : ""}`,
            ),
          );
        // 封票 (docs/judge-wake-design.md §5): fixed as it opens.
        if (declared.meta?.sealed)
          print(
            row(
              true,
              "结束前保密：红包结束前，红包站不给红包作者看大家提交了什么",
            ),
          );
        // 用网页填参数 (§7.2): opening asks the page, this does not.
        if (declared.form)
          print(row(true, `用网页填参数：${declared.form.page}`));
        shareRules = ["count", "minEach"].filter(
          (key) => declared.hongbao?.[key] !== undefined,
        );
        if (declared.meta?.pageOnly)
          print(row(true, "只能在网页里玩：点「开」直接打开网页，没有输入框"));
        defaults = [
          ...defaultsReminders(declared),
          ...(hooked && read.tests
            ? hookReminders(
                { hooks, network: networkOk ? all.network.list : null },
                read.tests,
                all.bytes,
              )
            : []),
          ...keyLikeParams(declared.params, network).map(
            (key) =>
              `params（${key}）像是密钥：放密钥用 type: "key"，判定器代码读不到，也不会公开`,
          ),
          ...addressReminders(declared, network),
          ...(declared.form?.plain
            ? ["form.plain 不起作用了：有网页就只用网页填，可以删掉"]
            : []),
        ];
        if (declared.params.length > 0) {
          print(row(true, "参数表单预览"));
          for (const item of declared.params) {
            print(`  ${paramLine(item, { params: declared.params, network })}`);
            if (item.guide) print(`    怎么填：${item.guide}`);
            for (const line of optionLines(item, declared.params))
              print(`    ${line}`);
          }
        }
        // explain() (§3.3): what the form says as it starts.
        const explained = all.explained;
        if (explained && "skipped" in explained)
          print(
            row(
              true,
              `explain()：默认参数没填全（${explained.skipped}），没跑`,
            ),
          );
        else if (explained && "failure" in explained) {
          print(row(false, "explain() 出错"));
          say(
            print,
            `  ${failureText(explained.failure, explained.detail)}`,
            "    ",
          );
          declaredOk = false;
        } else if (explained && "invalid" in explained) {
          print(row(false, "explain() 返回的不对"));
          print(`  ${explained.invalid}`);
          declaredOk = false;
        } else if (explained) {
          print(row(true, "explain()：默认参数时表单上写的"));
          for (const item of declared.params) {
            const warning = explained.warnings[item.key];
            const hint = explained.hints[item.key];
            if (warning) print(`  ${item.label}：⚠ ${warning}`);
            else if (hint) print(`  ${item.label}：${hint}`);
          }
          for (const line of explained.summary) print(`  ${line}`);
        }
      }
      // How its tests are read waits on what it exports being right.
      if (read.problem) print(row(false, read.problem));
      const tests = read.tests ?? [];
      const missing = hooked
        ? hookTestProblems(
            tests,
            hooks.names,
            networkOk &&
              (all.network.list ?? []).some(
                (_, index) =>
                  !hooks.only[index] ||
                  hooks.only[index].includes("onHongbaoEnd"),
              ),
          )
        : [];
      const good = all.results.filter((result) => result.passed).length;
      passed =
        networkOk &&
        declaredOk &&
        !read.problem &&
        tests.length > 0 &&
        good === tests.length &&
        missing.length === 0;
      if (tests.length > 0)
        print(
          row(
            good === tests.length && networkOk && declaredOk,
            `测试 ${good} / ${tests.length} 通过`,
          ),
        );
      if (tests.length > 0)
        for (const problem of missing) print(row(false, problem));
      for (const result of all.results)
        if (!result.passed)
          say(print, `  ${result.name}：${result.problem}`, "    ");
    }
  }
  if (unstable.length > 0)
    print(
      `提醒：两次跑出的结果不一样：${unstable.join("、")}。用了真随机，线上没法重放`,
    );
  for (const key of leaked)
    print(
      `提醒：公开数据里出现了结束后才公开的参数 ${key} 的值，开放后所有人都看得到。`,
    );
  // A hook's even() without n fails its test; the old style's shares by default.
  if (problems.length === 0 && !hooked)
    for (const { line, message } of uncountedShares(code))
      print(`提醒：第 ${line} 行 ${message}`);
  if (shareRules.length > 0)
    print(
      `提醒：hongbao 里的 ${shareRules.join("、")} 不起作用了：现在没有份数和每份至少，只有总奖池`,
    );
  for (const line of defaults) print(`提醒：${line}`);
  if (slowest !== null)
    print(
      isSlow(slowest)
        ? `提醒：最慢一次 ${slowest} 毫秒，超过 ${SLOW_MS} 毫秒，线上可能超时`
        : `  最慢一次 ${slowest} 毫秒`,
    );
  const wakeName = hooked ? "没有人提交的事件处理函数" : "定时更新（wake）";
  if (slowestWake !== null)
    print(
      isSlowWake(slowestWake)
        ? `提醒：最慢一次${wakeName}${slowestWake} 毫秒，超过 ${WAKE_SLOW_MS} 毫秒，线上可能超时`
        : `  最慢一次${wakeName}${slowestWake} 毫秒`,
    );
  if (loadNote) print(loadNote);
  print(
    `  judge.js ${sizeText(bytesOf(code))}（最多 ${LIMITS.codeBytes / 1024} KB），tests.json ${sizeText(bytesOf(testsText))}（最多 ${TESTS_BYTES / 1024} KB）`,
  );
  print(`  代码指纹 ${fingerprint}`);
  print(passed ? "可以去网站部署了" : "还不能开放");
  return { exitCode: passed ? 0 : 1, fingerprint, unstable };
}
