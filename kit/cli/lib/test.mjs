// npm test (协议第 5 节, 四个命令的输出): judge.js's imports checked by the
// site's rules first, then every test in tests.json, one line each, in the
// local sandbox. `npm test -- 名字` runs only the tests whose names have it.
import {
  checkSource,
  hookStepName,
  namesHooks,
  namesWakeAt,
  readHookTests,
  readTests,
  runHookTest,
  runTest,
  stepName,
} from "../../runtime/index.mjs";
import { readProjectFile } from "./files.mjs";
import { openSandbox } from "./sandbox.mjs";
import {
  failureText,
  hookSlowMs,
  isSlow,
  isSlowWake,
  printLogs,
  SLOW_HOOK_NOTE,
  SLOW_NOTE,
  SLOW_WAKE_NOTE,
  say,
  shortJson,
  slowLoadNote,
  unloadable,
} from "./words.mjs";

const slowStep = (step) =>
  step.hook
    ? step.ms > hookSlowMs(step.hook)
    : (step.wake ? isSlowWake : isSlow)(step.ms);
const slowNote = (step) =>
  step.hook ? SLOW_HOOK_NOTE : step.wake ? SLOW_WAKE_NOTE : SLOW_NOTE;

/** Steps that took too long, as "第 2、3 步". */
function slowSteps(steps) {
  const slow = steps.flatMap((step, index) =>
    slowStep(step) ? [index + 1] : [],
  );
  return slow.length > 0 ? `第 ${slow.join("、")} 步慢` : null;
}

/** What the passing line says in brackets, and the notes on what was slow. */
function timing(result) {
  if (!result.steps) {
    const slow = isSlow(result.ms);
    return {
      text: `${result.ms} 毫秒${slow ? "，慢" : ""}`,
      notes: slow ? [SLOW_NOTE] : [],
    };
  }
  const slow = slowSteps(result.steps);
  return {
    text: [`${result.steps.length} 步`, `${result.ms} 毫秒`, slow]
      .filter(Boolean)
      .join("，"),
    notes: result.steps.filter(slowStep).map(slowNote),
  };
}

function printOutput(print, result) {
  if (!result.steps) return printLogs(print, result.logs);
  for (const [index, step] of result.steps.entries()) {
    if (!step.logs?.length) continue;
    print(`  ${(step.hook ? hookStepName : stepName)(index, step)}`);
    printLogs(print, step.logs, "    ");
  }
}

export async function testCommand({ dir, args = [], print = console.log }) {
  const code = await readProjectFile(dir, "judge.js");
  const problems = checkSource(code);
  if (problems.length > 0) {
    for (const { line, message } of problems)
      print(`✗ judge.js 第 ${line} 行：${message}`);
    print("先改好上面的问题，测试没跑");
    return { exitCode: 1 };
  }
  const text = await readProjectFile(dir, "tests.json");
  const unread = (problem) => {
    print(`✗ ${problem}`);
    print("先改好 tests.json，测试没跑");
    return { exitCode: 1 };
  };
  // One with hooks is read once it is known which it has.
  const old = namesHooks(code) ? null : readTests(text);
  if (old && "problem" in old) return unread(old.problem);
  const sandbox = await openSandbox(code);
  const { declarations } = sandbox;
  const [wrong, what] =
    "problems" in sandbox.network
      ? [sandbox.network.problems, " judge.js 的 network"]
      : [declarations.problems, "上面的问题"];
  if (wrong.length > 0) {
    for (const problem of wrong) print(`✗ ${problem}`);
    print(`先改好${what}，测试没跑`);
    await sandbox.close();
    return { exitCode: 1 };
  }
  const hooked = sandbox.style === "hooks";
  const read = hooked
    ? readHookTests(text, declarations.hooks.names)
    : (old ?? readTests(text));
  if ("problem" in read) {
    await sandbox.close();
    return unread(read.problem);
  }
  const filter = args
    .filter((arg) => !arg.startsWith("--"))
    .join(" ")
    .trim();
  const tests = filter
    ? read.tests.filter((test) => test.name.includes(filter))
    : read.tests;
  if (tests.length === 0) {
    print(`没有名字里含“${filter}”的测试`);
    await sandbox.close();
    return { exitCode: 1 };
  }
  // 协议第三版: each test's params, held to what is declared and to check().
  const options = {
    params: declarations.params,
    points: declarations.meta?.points === true,
    raise: declarations.meta?.raise === true,
    ...(declarations.check ? { check: sandbox.check } : {}),
    ...(hooked
      ? { hooks: declarations.hooks.names }
      : {
          ...(declarations.setup ? { setup: sandbox.setup } : {}),
          ...(declarations.wake ? { wake: sandbox.wake } : {}),
          namesWakeAt: namesWakeAt(code),
        }),
  };
  const runOne = (test) =>
    hooked
      ? runHookTest(test, sandbox.hook, options)
      : runTest(test, sandbox.run, options);
  let passed = 0;
  const notes = new Set();
  let loaded = true;
  try {
    for (const [index, test] of tests.entries()) {
      const result = await runOne(test);
      if (result.failure && unloadable(result.failure.kind)) {
        const { kind, detail } = result.failure;
        say(print, `✗ ${test.name}：${failureText(kind, detail)}`);
        printOutput(print, result);
        if (index < tests.length - 1) print("代码加载不了，后面的测试没跑");
        loaded = false;
        break;
      }
      if (result.passed) {
        passed += 1;
        const took = timing(result);
        for (const note of took.notes) notes.add(note);
        print(`✓ ${test.name}（${took.text}）`);
      } else {
        say(print, `✗ ${test.name}：${result.problem}`);
        if (result.actual) print(`  实际：${shortJson(result.actual)}`);
      }
      printOutput(print, result);
    }
  } finally {
    await sandbox.close();
  }
  for (const note of notes) print(note);
  const loadNote = loaded && slowLoadNote(sandbox.loadMs);
  if (loadNote) print(loadNote);
  print(`测试 ${passed} / ${tests.length} 通过`);
  return { exitCode: passed === tests.length ? 0 : 1 };
}
