// npm run replay -- judge-records-xxx.json (协议第 5、6 节): the sender's
// full records, judged again by the local judge.js. First that this is the
// code the 红包 opened with (its fingerprint) and that the seed is the one
// sealed at opening (its commitment); then every judgment, given what the
// site gave it (runtime/records.mjs) and its requests the answers the site
// got (第 9 节), compared on the requests, ok, the amount the code asked,
// the reply and the state; from the fourth protocol setup() at opening
// first, and each view, line in 动态 and end too; from the fifth, each add
// and settle, what it wrote for the one judged (player) and for others, and
// each wake() where it ran between them (docs/judge-wake-design.md §3). A
// 红包 runs the protocol it opened with: an earlier protocol's records
// replay on its runtime, kept frozen. Written with hooks, the file says every
// run in turn (HookRecords, docs/judge-hooks-design.md §6), and each is
// compared on all that its answer may write.
import { resolve } from "node:path";
import {
  answersOf,
  defaultCount,
  givenOf,
  HOOK_NAMES,
  HOOK_RECORDS,
  HOOKS,
  LEDGER_PROTOCOL,
  paramsCommitment,
  readHookAnswer,
  readVerdict,
  readWake,
  runsOf,
  sameJson,
  seedCommitment,
  setupSeed,
  submissionSeed,
  timeText,
  unitsOfRecords,
  userSeed,
  wakeSeed,
} from "../../runtime/index.mjs";
import {
  fingerprintOf,
  KitError,
  readProjectFile,
  readText,
} from "./files.mjs";
import { openSandbox, PROTOCOL } from "./sandbox.mjs";
import { failureText, say, shortJson, unloadable } from "./words.mjs";

const HEX64 = /^[0-9a-f]{64}$/;
const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isWhole = (value) => Number.isSafeInteger(value);

/** The same of what one of a judge.js written with hooks has in place of judgments. */
function runsProblem({ hooks, runs }) {
  if (
    !Array.isArray(hooks) ||
    !hooks.every((name) => HOOK_NAMES.includes(name))
  )
    return "缺 hooks，或者里面有这个开发包不认识的事件处理函数";
  if (!Array.isArray(runs)) return "缺 runs";
  for (const [index, run] of runs.entries()) {
    const submits = HOOKS[run?.hook] === "submit";
    if (
      !HOOK_NAMES.includes(run?.hook) ||
      !isWhole(run.at) ||
      typeof run.title !== "string" ||
      !isObject(run.answer) ||
      (submits && !isWhole(run.user?.id))
    )
      return `第 ${index + 1} 次执行的记录不全`;
  }
  return null;
}

/** What makes this not a records file the site gave: null when it is one. */
function recordsProblem(records) {
  if (!isObject(records)) return "要是一个对象";
  if (!isWhole(records.protocol)) return "缺 protocol";
  const { hongbao, judgments } = records;
  if (!isObject(hongbao)) return "缺 hongbao";
  if (typeof hongbao.id !== "string") return "缺 hongbao.id";
  // Protocol 5 has no shares.
  const ledger = records.protocol >= LEDGER_PROTOCOL;
  for (const key of [
    "total",
    ...(ledger ? [] : ["count", "minEach"]),
    "openedAt",
    "endsAt",
  ])
    if (!isWhole(hongbao[key])) return `缺 hongbao.${key}`;
  for (const key of ["fingerprint", "seedCommitment"])
    if (typeof hongbao[key] !== "string") return `缺 hongbao.${key}`;
  // From protocol 5 the site writes the unit the code was told.
  if (
    hongbao.unit !== undefined &&
    (typeof hongbao.unit !== "string" ||
      typeof hongbao.step !== "string" ||
      (hongbao.points != null && !isObject(hongbao.points)))
  )
    return "hongbao.unit、step、points 不对";
  if (hongbao.seed !== null && typeof hongbao.seed !== "string")
    return "hongbao.seed 要是字符串或 null";
  if (records.params !== undefined && !isObject(records.params))
    return "params 要是一个对象";
  const { setup } = records;
  if (
    setup !== undefined &&
    (!isObject(setup) || !isWhole(setup.at) || typeof setup.title !== "string")
  )
    return "开放时 setup 的记录不全";
  if (records.protocol === HOOK_RECORDS) return runsProblem(records);
  const { wakes } = records;
  if (wakes !== undefined && (!ledger || !Array.isArray(wakes)))
    return "定时更新的记录（wakes）不对";
  for (const [index, wake] of (wakes ?? []).entries())
    if (
      !isWhole(wake?.n) ||
      !isWhole(wake.dueAt) ||
      !isWhole(wake.at) ||
      !isWhole(wake.after) ||
      typeof wake.title !== "string" ||
      !isObject(wake.answer)
    )
      return `第 ${index + 1} 次定时更新的记录不全`;
  if (!Array.isArray(judgments)) return "缺 judgments";
  for (const [index, judgment] of judgments.entries()) {
    const { user, verdict } = judgment ?? {};
    if (
      !isWhole(judgment?.at) ||
      typeof judgment.input !== "string" ||
      typeof judgment.title !== "string" ||
      !isObject(user) ||
      !isWhole(user.id) ||
      !isWhole(user.attempts) ||
      !isObject(verdict) ||
      (!ledger && typeof verdict.ok !== "boolean")
    )
      return `第 ${index + 1} 次判定的记录不全`;
  }
  return null;
}

const said = (message) => (message === undefined ? "没有回复" : `“${message}”`);

const requestText = (request) =>
  `${request.method} ${request.url}${request.body === undefined ? "" : `（请求体 ${shortJson(request.body, 200)}）`}`;

/** Where the replay's requests differ from those the site sent. */
function requestDifferences(recorded = [], answer) {
  const asked = answer.requests ?? [];
  const found = [];
  for (
    let index = 0;
    index < Math.max(recorded.length, asked.length);
    index += 1
  ) {
    const was = recorded[index];
    const now = asked[index];
    if (!now)
      found.push(`第 ${index + 1} 个请求 记录是 ${requestText(was)}，重放没发`);
    else if (!was)
      found.push(
        `第 ${index + 1} 个请求 记录里没有，重放发了 ${requestText(now)}`,
      );
    else if (
      was.method !== now.method ||
      was.url !== now.url ||
      (was.body ?? "") !== (now.body ?? "")
    )
      found.push(
        `第 ${index + 1} 个请求 记录是 ${requestText(was)}，重放是 ${requestText(now)}`,
      );
  }
  return found;
}

/**
 * Where a replayed state or view (`name` in `recorded`) differs from the
 * recorded one; `label` says where it was ("player.state").
 */
function changeDifferences(name, recorded, change, label = name) {
  const wrote = !change.keep;
  if (Object.hasOwn(recorded, name) !== wrote)
    return [
      wrote ? `记录里没写 ${label}，重放写了` : `记录里写了 ${label}，重放没写`,
    ];
  if (wrote && !sameJson(recorded[name] ?? null, change.value))
    return [
      `${label} 记录是 ${shortJson(recorded[name] ?? null, 300)}，重放是 ${shortJson(change.value, 300)}`,
    ];
  return [];
}

const askedText = (at) => (at === null ? "没有下一次" : timeText(at));
const noticesText = (count) => (count === null ? "没写" : `${count} 条`);

/**
 * Where the wakeAt and notices written differ (docs/judge-wake-design.md
 * §1), as the code wrote them: null for none asked for, or not written.
 */
function wakingDifferences(was, now) {
  const found = [];
  if (was.wakeAt !== now.wakeAt)
    found.push(
      `wakeAt 记录是 ${askedText(was.wakeAt)}，重放是 ${askedText(now.wakeAt)}`,
    );
  if (was.notices !== now.notices)
    found.push(
      `notices 记录是 ${noticesText(was.notices)}，重放是 ${noticesText(now.notices)}`,
    );
  return found;
}

/**
 * Where the reveal written differs (§7.1), only when the record has one: a
 * file from before it was recorded says nothing of it.
 */
function revealDifferences(recorded, { reveal }) {
  const was = recorded.reveal ?? null;
  return was === null || sameJson(was, reveal)
    ? []
    : [
        `reveal 记录是 ${shortJson(was, 300)}，重放${reveal === null ? "没写" : `是 ${shortJson(reveal, 300)}`}`,
      ];
}

/**
 * setup()'s answer at opening against the recorded one (协议第四版). What
 * it asks for of wake() counts only for a code that exports it, and was
 * not recorded before there was one (`wakes`).
 */
function setupDifferences(recorded, opened, wakes) {
  if ("failure" in opened)
    return [`重放时${failureText(opened.failure, opened.detail)}`];
  return [
    ...changeDifferences("state", recorded, opened.state),
    ...changeDifferences("view", recorded, opened.view),
    ...(wakes
      ? wakingDifferences(
          {
            wakeAt: recorded.wakeAt ?? null,
            notices: recorded.notices ?? null,
          },
          opened,
        )
      : []),
    ...revealDifferences(recorded, opened),
  ];
}

const announced = (text) => (text === undefined ? "没有动态" : `“${text}”`);

/** others as read, comparable: what each was written, kept or not. */
const othersOf = (others) =>
  others.map(({ id, add, settle, state, view, param, message }) => ({
    id,
    add,
    settle,
    state: state.keep ? "不变" : state.value,
    view: view.keep ? "不变" : view.value,
    param: param.keep ? "不变" : param.value,
    message: message ?? null,
  }));

/**
 * Protocol 5's differences: the recorded answer, read as the site read it,
 * against the replay's — add, settle, the reply, the shared state and
 * view, the one judged's own (their 链接参数 as read: the records call it
 * link), others, the line in 动态 and end.
 */
function ledgerDifferences(recorded, reading, share) {
  const was = readVerdict(recorded, share, LEDGER_PROTOCOL);
  if ("error" in was) return [`记录里的返回读不了：${was.error.detail}`];
  const found = [];
  if (was.add !== reading.add)
    found.push(`add 记录是 ${was.add}，重放是 ${reading.add}`);
  if (was.settle !== reading.settle)
    found.push(`settle 记录是 ${was.settle}，重放是 ${reading.settle}`);
  if (was.message !== reading.message)
    found.push(
      `回复 记录是${said(was.message)}，重放是${said(reading.message)}`,
    );
  found.push(...changeDifferences("state", recorded, reading.state));
  found.push(...changeDifferences("view", recorded, reading.view));
  const player = isObject(recorded.player) ? recorded.player : {};
  found.push(
    ...changeDifferences("state", player, reading.player.state, "player.state"),
    ...changeDifferences("view", player, reading.player.view, "player.view"),
    ...changeDifferences(
      "param",
      was.player.param.keep ? {} : { param: was.player.param.value },
      reading.player.param,
      "player.param",
    ),
  );
  if (!sameJson(othersOf(was.others), othersOf(reading.others)))
    found.push(
      `others 记录是 ${shortJson(othersOf(was.others), 300)}，重放是 ${shortJson(othersOf(reading.others), 300)}`,
    );
  if (was.announce !== reading.announce)
    found.push(
      `动态 记录是${announced(was.announce)}，重放是${announced(reading.announce)}`,
    );
  if (was.end !== reading.end)
    found.push(
      was.end ? "记录里结束了红包，重放没结束" : "记录里没结束红包，重放结束了",
    );
  return found;
}

/** One of a wake()'s others, comparable; "没有" past the end of the list. */
const wakeOtherText = (other) =>
  other === undefined
    ? "没有"
    : shortJson({ ...other, message: other.message ?? null }, 300);

/**
 * A wake()'s differences (docs/judge-wake-design.md §3): the recorded
 * answer, read as the site read it, against the replay's. Its others may
 * be 500: the first that differs is said.
 */
function wakeDifferences(recorded, reading) {
  const was = readWake(recorded);
  if ("error" in was) return [`记录里的返回读不了：${was.error.detail}`];
  const found = [
    ...changeDifferences("state", recorded, reading.state),
    ...changeDifferences("view", recorded, reading.view),
  ];
  const others = Array.from(
    { length: Math.max(was.others.length, reading.others.length) },
    (_, index) => [
      wakeOtherText(was.others[index]),
      wakeOtherText(reading.others[index]),
    ],
  );
  const first = others.findIndex(([then, now]) => then !== now);
  if (first >= 0)
    found.push(
      `others 第 ${first + 1} 项 记录是 ${others[first][0]}，重放是 ${others[first][1]}`,
    );
  found.push(
    ...wakingDifferences(was, reading),
    ...revealDifferences(recorded, reading),
  );
  if (was.end !== reading.end)
    found.push(
      was.end ? "记录里结束了红包，重放没结束" : "记录里没结束红包，重放结束了",
    );
  return found;
}

/** Where the replay's answer differs from the recorded one. */
function differences(recorded, reading) {
  const found = [];
  if (recorded.ok !== reading.ok)
    found.push(`ok 记录是 ${recorded.ok}，重放是 ${reading.ok}`);
  else if (reading.ok && recorded.amount !== reading.asked)
    found.push(
      `代码给的金额 记录是 ${recorded.amount}，重放是 ${reading.asked}`,
    );
  if (recorded.message !== reading.message)
    found.push(
      `回复 记录是${said(recorded.message)}，重放是${said(reading.message)}`,
    );
  found.push(...changeDifferences("state", recorded, reading.state));
  // 协议第四版: an earlier protocol's reading has none of them.
  if (reading.view) {
    found.push(...changeDifferences("view", recorded, reading.view));
    if (recorded.announce !== reading.announce)
      found.push(
        `动态 记录是${announced(recorded.announce)}，重放是${announced(reading.announce)}`,
      );
    if ((recorded.end === true) !== reading.end)
      found.push(
        recorded.end
          ? "记录里结束了红包，重放没结束"
          : "记录里没结束红包，重放结束了",
      );
  }
  return found;
}

/** A text as the site keeps it. */
const kept = (text) => text?.replaceAll("\0", "") || undefined;
/** What an answer wrote of something, comparable and to be said. */
const writtenOf = (value) =>
  value === undefined || value === null || value === false
    ? "没写"
    : isObject(value) && typeof value.keep === "boolean"
      ? value.keep
        ? "没写"
        : shortJson(value.value, 300)
      : shortJson(value, 300);
const wrote = (value) =>
  isObject(value) && typeof value.keep === "boolean"
    ? value.keep
      ? undefined
      : { value: value.value }
    : (value ?? undefined);

/** Where one reading's `names` differ from another's, each called `label`. */
const fieldDifferences = (names, was, now, label = "") =>
  names.flatMap((name) =>
    sameJson(wrote(was[name]) ?? null, wrote(now[name]) ?? null)
      ? []
      : [
          `${label}${name} 记录是 ${writtenOf(was[name])}，重放是 ${writtenOf(now[name])}`,
        ],
  );

/** One of an answer's `players`, as the site keeps it. */
const personOf = (person) => ({
  ...person,
  add: person.add === 0 ? null : person.add,
  message: kept(person.message),
  announce: kept(person.announce),
  timers:
    person.timers.length > 0
      ? Object.fromEntries(person.timers.map(({ key, at }) => [key, at]))
      : null,
});
const PERSON_FIELDS = [
  "id",
  "add",
  "settle",
  "state",
  "view",
  "param",
  "message",
  "notify",
  "last",
  "timers",
  "reminders",
  "announce",
];

/**
 * A run's differences: the recorded answer as the site read it against the
 * replay's. Its players may be thousands: the first that differs is said.
 */
function runDifferences(was, now) {
  if (now.refuse !== null) return [`重放不让参加：“${now.refuse}”`];
  if (now.retryAfter !== null)
    return [`重放要过 ${now.retryAfter} 秒再执行一次`];
  const found = fieldDifferences(
    ["state", "view", "timer", "notices", "reveal", "end"],
    was,
    now,
  );
  if (was.self && now.self)
    found.push(
      ...fieldDifferences(
        PERSON_FIELDS,
        personOf(was.self),
        personOf(now.self),
        "本人的 ",
      ),
    );
  for (
    let index = 0;
    index < Math.max(was.others.length, now.others.length);
    index += 1
  ) {
    const then = was.others[index];
    const other = now.others[index];
    if (!then || !other)
      return [
        ...found,
        `players ${was.self ? "里别人的" : ""}第 ${index + 1} 项 ${then ? `记录是 ${then.id}，重放没有` : `记录里没有，重放是 ${other.id}`}`,
      ];
    const differs = fieldDifferences(
      PERSON_FIELDS,
      personOf(then),
      personOf(other),
      `players 里 ${then.id} 的 `,
    );
    if (differs.length > 0) return [...found, ...differs];
  }
  return found;
}

/** Every run of a judge.js written with hooks, again. */
async function replayRuns(records, code, print) {
  const total = records.runs.length;
  if (total === 0) {
    print("记录里还没有执行过");
    return { exitCode: 0 };
  }
  const sandbox = await openSandbox(code);
  let differing = 0;
  let replayed = 0;
  try {
    for (const { run, input, seeds, reading } of runsOf(records)) {
      const { hook, user } = run;
      const answer = await sandbox.hook(hook, input, seeds, answersOf(run));
      const found = requestDifferences(run.fetches, answer);
      if ("error" in reading)
        found.push(`记录里的返回读不了：${reading.error.detail}`);
      if ("failure" in answer)
        found.push(`重放时${failureText(answer.failure, answer.detail)}`);
      else {
        const now = readHookAnswer(answer.answer, hook, {
          ...(user ? { selfId: user.id } : {}),
          canRetry: run.canRetry === true,
        });
        if ("error" in now) found.push(`重放时返回不对：${now.error.detail}`);
        else if (!("error" in reading))
          found.push(...runDifferences(reading, now));
      }
      replayed += 1;
      const label = `第 ${replayed} 次（${hook}${user ? `，${user.username}` : ""}）`;
      if (found.length === 0) print(`${label} 一致`);
      else {
        differing += 1;
        say(print, `${label} 不一致：${found.join("；")}`);
      }
      if ("failure" in answer && unloadable(answer.failure)) {
        if (replayed < total) print("代码加载不了，后面的执行没重放");
        break;
      }
    }
  } finally {
    await sandbox.close();
  }
  if (replayed < total)
    print(`重放了 ${replayed} / ${total} 次执行，${differing} 次不一致`);
  else
    print(
      differing === 0
        ? `${total} 次执行全部一致`
        : `${total} 次执行里 ${differing} 次不一致`,
    );
  return { exitCode: differing === 0 && replayed === total ? 0 : 1 };
}

export async function replayCommand({
  dir,
  args = [],
  cwd = dir,
  print = console.log,
}) {
  const file = args.find((arg) => !arg.startsWith("--"));
  if (!file)
    throw new KitError(
      "要写下载的完整记录：npm run replay -- judge-records-xxx.json",
    );
  const text = await readText(resolve(cwd, file), file);
  let records;
  try {
    records = JSON.parse(text);
  } catch (error) {
    throw new KitError(`${file} 不是有效的 JSON：${error.message}`);
  }
  const problem = recordsProblem(records);
  if (problem)
    throw new KitError(`${file} 不像是网站上下载的完整记录：${problem}`);
  const { hongbao } = records;
  const hooked = records.protocol === HOOK_RECORDS;
  if (!hooked && (records.protocol < 1 || records.protocol > PROTOCOL))
    throw new KitError(
      `记录是第 ${records.protocol} 版协议，这个开发包只认第 1 到第 ${PROTOCOL} 版：换一个新的开发包再重放`,
    );

  const code = await readProjectFile(dir, "judge.js");
  const fingerprint = fingerprintOf(code);
  if (fingerprint !== hongbao.fingerprint) {
    print("✗ 本地 judge.js 的指纹和记录里的不一样");
    print(`  本地 ${fingerprint}`);
    print(`  记录 ${hongbao.fingerprint}`);
    print(
      "红包用的不是这份代码：换成开放时的 judge.js（结束后红包页上能看到）再重放",
    );
    return { exitCode: 1 };
  }
  print(`✓ 指纹一致 ${fingerprint}`);
  if (hongbao.seed === null) {
    print("✗ 记录里还没有种子：红包结束后才公开，到时候再下载一次完整记录");
    return { exitCode: 1 };
  }
  if (
    !HEX64.test(hongbao.seed) ||
    seedCommitment(hongbao.id, hongbao.seed) !== hongbao.seedCommitment
  ) {
    print("✗ 种子和封存值对不上：记录里的种子不是开放时封存的那个");
    return { exitCode: 1 };
  }
  print("✓ 种子和封存值对得上");
  // 协议第三版: the secret params against their 封存值 (opening's).
  const sealed = records.paramsSealed;
  if (sealed?.salt) {
    const secret = Object.fromEntries(
      sealed.keys
        .filter((key) => Object.hasOwn(records.params ?? {}, key))
        .map((key) => [key, records.params[key]]),
    );
    if (paramsCommitment(secret, sealed.salt) !== sealed.commitment) {
      print(
        "✗ 结束后公开的参数和封存值对不上：记录里的参数不是开放时封存的那份",
      );
      return { exitCode: 1 };
    }
    print("✓ 结束后公开的参数和封存值对得上");
  }
  if (hooked) return replayRuns(records, code, print);
  const { setup } = records;
  const wakes = records.wakes?.length ?? 0;
  const nothing = records.judgments.length === 0 && wakes === 0;
  if (nothing && !setup) {
    print("记录里还没有判定");
    return { exitCode: 0 };
  }

  const given = givenOf(records);
  const ledger = records.protocol >= LEDGER_PROTOCOL;
  const sandbox = await openSandbox(code, { protocol: records.protocol });
  let differing = 0;
  let replayed = 0;
  let setupDiffers = false;
  /** Says how one went; false when the code will not load for the rest. */
  const report = (label, found, answer, more) => {
    replayed += 1;
    if (found.length === 0) print(`${label} 一致`);
    else {
      differing += 1;
      say(print, `${label} 不一致：${found.join("；")}`);
    }
    if (!("failure" in answer) || !unloadable(answer.failure)) return true;
    if (more) print("代码加载不了，后面的判定没重放");
    return false;
  };
  try {
    // 协议第四版: what setup() answered at opening, with the same seed.
    if (setup) {
      const numbers = {
        title: setup.title,
        total: hongbao.total,
        // Protocol 5 tells setup() n and 0.01 (no shares).
        count: ledger ? defaultCount(hongbao.total) : hongbao.count,
        minEach: ledger ? 1 : hongbao.minEach,
        // And its unit, as on the site (opening.ts hongbaoForJudge): a
        // setup() that wrote hongbao.unit replayed as 不一致 without it
        // (sweep 2026-11-21).
        ...(ledger ? unitsOfRecords(records) : {}),
      };
      const open = async (times) => {
        const opened = await sandbox.setup(
          records.params ?? {},
          { ...numbers, ...times },
          { now: setup.at, seed: setupSeed(hongbao.id, hongbao.seed) },
        );
        return opened
          ? setupDifferences(setup, opened, sandbox.declarations.wake)
          : ["重放的协议没有 setup"];
      };
      const { openedAt, endsAt } = hongbao;
      let found = await open(ledger ? { openedAt, endsAt } : {});
      // Not told these when it opened before setup() was
      // (docs/judge-wake-design.md §7): the records do not say which.
      if (found.length > 0 && ledger) {
        const before = await open({});
        if (before.length === 0) found = before;
      }
      setupDiffers = found.length > 0;
      if (!setupDiffers) print("开放时 setup 一致");
      else say(print, `开放时 setup 不一致：${found.join("；")}`);
      if (nothing) {
        print("记录里还没有判定");
        return { exitCode: Number(setupDiffers) };
      }
    }
    let judged = 0;
    for (const [index, one] of given.entries()) {
      const more = index < given.length - 1;
      if ("wake" in one) {
        const { wake, input, settled } = one;
        const answer = await sandbox.wake(
          input,
          { seed: wakeSeed(hongbao.id, hongbao.seed, wake.n), settled },
          answersOf(wake),
        );
        const found = requestDifferences(wake.fetches, answer);
        if ("failure" in answer)
          found.push(`重放时${failureText(answer.failure, answer.detail)}`);
        else {
          const reading = readWake(answer.answer);
          found.push(
            ...("error" in reading
              ? [`重放时返回不对：${reading.error.detail}`]
              : wakeDifferences(wake.answer, reading)),
          );
        }
        if (!report(`第 ${wake.n} 次定时更新`, found, answer, more)) break;
        continue;
      }
      const { submission } = one;
      const { id, attempts } = submission.user;
      const judgment = records.judgments[judged];
      judged += 1;
      const answer = await sandbox.run(
        submission,
        {
          submission: submissionSeed(hongbao.id, hongbao.seed, id, attempts),
          user: userSeed(hongbao.id, hongbao.seed, id),
        },
        answersOf(judgment),
      );
      const found = requestDifferences(judgment.fetches, answer);
      if ("failure" in answer)
        found.push(`重放时${failureText(answer.failure, answer.detail)}`);
      else {
        const reading = readVerdict(
          answer.verdict,
          submission.share,
          records.protocol,
        );
        found.push(
          ...("error" in reading
            ? [`重放时返回不对：${reading.error.detail}`]
            : ledger
              ? ledgerDifferences(judgment.verdict, reading, submission.share)
              : differences(judgment.verdict, reading)),
        );
      }
      if (!report(`第 ${judged} 次判定`, found, answer, more)) break;
    }
  } finally {
    await sandbox.close();
  }
  const total = given.length;
  const all = `${records.judgments.length} 次判定${wakes > 0 ? `、${wakes} 次定时更新` : ""}`;
  if (replayed < total)
    print(
      `重放了 ${replayed} / ${total} 次判定${wakes > 0 ? "和定时更新" : ""}，${differing} 次不一致`,
    );
  else
    print(
      differing === 0 ? `${all}全部一致` : `${all}里 ${differing} 次不一致`,
    );
  // A setup that differs is said above, and fails the replay.
  return {
    exitCode: differing === 0 && replayed === total && !setupDiffers ? 0 : 1,
  };
}
