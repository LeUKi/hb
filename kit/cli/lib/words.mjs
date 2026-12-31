// How the commands say things: amounts, failures, console output.
import { formatUnits, HOOKS, timeText } from "../../runtime/index.mjs";

/**
 * On the site a judgment has 50 ms of CPU: slower than that here may time
 * out there. Here, not in sandbox.mjs: sandbox imports signer, which
 * imports this, so taking it from sandbox ran before it was set.
 */
export const SLOW_MS = 50;
/** And a wake() 200 (docs/judge-wake-design.md §1). */
export const WAKE_SLOW_MS = 200;

/**
 * The 最小单位 amounts count in and their unit: 分 and LDC unless
 * simulate.json makes the 红包 a 三方积分红包 (hongbao.points), set once
 * a run starts.
 */
let amountStep = "0.01";
let amountUnit = "LDC";
export function amountsIn(points) {
  amountStep = points?.step ?? "0.01";
  amountUnit = points?.unit ?? "LDC";
}
/** "LDC", or the 三方积分's unit. */
export const unitNow = () => amountUnit;

/**
 * 2000 → "20.00", in 最小单位 for 三方积分: digits alone, as a page's SDK
 * and the signed 红包信息 carry an amount.
 */
export const yuan = (amount) => formatUnits(amount, amountStep);

/** 123450 → "1,234.50": the same to read, as the site shows amounts. */
export const shownYuan = (amount) =>
  yuan(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "2026-10-24 12:30", 北京时间, with seconds when there are any. */
export const whenText = (ms) =>
  timeText(ms)
    .slice(0, ms % 60_000 === 0 ? 16 : 19)
    .replace("T", " ");

/** Why a share was pulled into its range (the site's 我的提交 says the same). */
export const NOTE_WORDS = {
  cap: "按上限发",
  floor: "按每份至少发",
  last: "最后一份，发完剩下的",
};

const FAILURE_WORDS = {
  load: "代码加载不了",
  threw: "代码抛错",
  invalid: "返回不对",
  timeout: "超时",
  memory: "内存超了",
  unavailable: "本地的沙箱停了",
};

/** A sandbox failure in words: "代码抛错：TypeError: …". */
export function failureText(kind, detail) {
  // no-judge's detail already says it all.
  if (kind === "no-judge") return detail;
  return `${FAILURE_WORDS[kind] ?? "出错"}：${detail}`;
}

/** Code that does not load fails every judgment alike: stop at the first. */
export const unloadable = (failure) =>
  failure === "load" || failure === "no-judge";

export const isSlow = (ms) => ms > SLOW_MS;
export const isSlowWake = (ms) => ms > WAKE_SLOW_MS;
/** What a hook has of CPU on the site: a submission's 50 ms, the rest 200. */
export const hookSlowMs = (hook) =>
  HOOKS[hook] === "submit" ? SLOW_MS : WAKE_SLOW_MS;

export const SLOW_NOTE = `标“慢”的判定超过 ${SLOW_MS} 毫秒：线上每次判定只有 ${SLOW_MS} 毫秒 CPU，可能超时`;
export const SLOW_WAKE_NOTE = `标“慢”的定时更新超过 ${WAKE_SLOW_MS} 毫秒：线上每次只有 ${WAKE_SLOW_MS} 毫秒 CPU，可能超时`;

export const SLOW_HOOK_NOTE = `标“慢”的超过了线上给的 CPU 时间，可能超时：提交的 hook 每次 ${SLOW_MS} 毫秒，别的 ${WAKE_SLOW_MS} 毫秒`;

/**
 * judge.js's top level, when it is slow: the site imports judge.js inside
 * a sandbox's first judgment (runtime/main.mjs), so its time counts there.
 */
export const slowLoadNote = (ms) =>
  ms !== null && isSlow(ms)
    ? `提醒：judge.js 顶层的代码跑了 ${ms} 毫秒，超过 ${SLOW_MS} 毫秒：线上算在每个沙箱的第一次判定里，可能超时`
    : null;

/** Short JSON for a line: long values are cut, with "…". */
export function shortJson(value, max = 1000) {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** A line that may run on (an error message, say): what follows is indented. */
export function say(print, text, indent = "  ") {
  const [first, ...rest] = text.split("\n");
  print(first);
  for (const line of rest) print(`${indent}${line}`);
}

/** console output, indented under the line it belongs to. */
export function printLogs(print, logs, indent = "  ") {
  for (const line of logs ?? [])
    for (const part of line.split("\n")) print(`${indent}${part}`);
}
