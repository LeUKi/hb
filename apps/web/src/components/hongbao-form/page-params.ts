import {
  type AmountUnit,
  formatUnitAmount,
  type JudgeParam,
} from "@hb/contracts";
import { PARAM_LIMITS } from "../../../../../kit/runtime/params.mjs";
import { amountOf, integerOf, setBy } from "./params-fields";

// What a 判定器's own page to fill its params on is given of them and what it
// may set (docs/judge-wake-design.md §7.2): the form holds the values as the
// site's own fields leave them, and what a page sets is made the same, so
// the same rules read it, and those fields can show it once it is locked.

type Values = Record<string, unknown>;
type Table = Extract<JudgeParam, { type: "table" }>;
type Column = Table["columns"][number];

/** All a page may set at once, as the params themselves (PARAM_LIMITS). */
const MAX_BYTES = 16 * 1024;

/** 密钥 and 地址 never go to a page nor come from one: the site asks them. */
export const siteFills = (item: JudgeParam) =>
  item.type === "key" || item.type === "url";

/** The params as a page gets them: each of its own, null while not filled. */
export function valuesForPage(params: readonly JudgeParam[], values: Values) {
  return Object.fromEntries(
    params
      .filter((item) => !siteFills(item))
      .map((item) => {
        const value = values[item.key] ?? null;
        return [
          item.key,
          item.type === "table" && Array.isArray(value)
            ? (value as (Values | null)[]).map((row) =>
                Object.fromEntries(
                  item.columns.map(({ key }) => [key, row?.[key] ?? null]),
                ),
              )
            : value,
        ];
      }),
  );
}

type Read = { value: unknown } | { problem: string };

/**
 * A text, whole number, amount or time as its field would leave it: none its
 * field could not show again (once timed or opened, it is what shows them).
 */
function scalarOf(
  item: JudgeParam | Column,
  value: unknown,
  name: string,
  unit: AmountUnit,
): Read {
  if (value === null) return { value: null };
  const typed = typeof value === "string";
  switch (item.type) {
    case "integer":
    case "money": {
      if (typed && value.trim() === "") return { value: null };
      if (item.type === "integer") {
        if (typed) return { value: integerOf(value) };
        return Number.isSafeInteger(value)
          ? { value }
          : { problem: `${name}要写整数` };
      }
      const units = `多少个 ${formatUnitAmount(unit.step, unit.step)} ${unit.unit}`;
      // "50" in the site's own box is 50 LDC, and 50 here 0.50: a box's text
      // handed over as it is would be a hundred times what its page meant.
      // Text that is no amount is what a sender left there, given back.
      if (typed)
        return typeof amountOf(value, unit) === "number"
          ? { problem: `${name}是金额，要写数字，不能写文字：${units}` }
          : { value };
      if (!Number.isSafeInteger(value))
        return { problem: `${name}是金额，要写整数：${units}` };
      return Number.isSafeInteger(Number(value) * unit.step)
        ? { value }
        : { problem: `${name}太大了` };
    }
    case "time":
      if (typeof value !== "number" || !Number.isSafeInteger(value))
        return { problem: `${name}是时间，要写毫秒数` };
      if (value < PARAM_LIMITS.timeFrom || value >= PARAM_LIMITS.timeUntil)
        return { problem: `${name}要在 2000–2100 年之间` };
      // To the minute, all its field can say.
      return { value: Math.floor(value / 60_000) * 60_000 };
    default:
      return typed ? { value } : { problem: `${name}要写文字` };
  }
}

function rowsOf(item: Table, rows: unknown[], unit: AmountUnit): Read {
  const taken: Values[] = [];
  for (const [index, row] of rows.entries()) {
    const nth = `${item.label}第 ${index + 1} 行`;
    if (typeof row !== "object" || row === null || Array.isArray(row))
      return { problem: `${nth}要写成 { 列的 key: 值 }` };
    const cells = row as Values;
    const extra = Object.keys(cells).find(
      (key) => !item.columns.some((column) => column.key === key),
    );
    if (extra !== undefined)
      return { problem: `${nth}没有 ${extra.slice(0, 40)} 这一列` };
    const kept: Values = {};
    for (const column of item.columns) {
      const read = scalarOf(
        column,
        cells[column.key] ?? null,
        `${nth}的${column.label}`,
        unit,
      );
      if ("problem" in read) return read;
      kept[column.key] = read.value;
    }
    taken.push(kept);
  }
  return { value: taken };
}

function readOne(item: JudgeParam, value: unknown, unit: AmountUnit): Read {
  if (item.type === "switch")
    return value === null || typeof value === "boolean"
      ? { value: value === true }
      : { problem: `${item.label}是开关，要写 true 或 false` };
  if (item.type !== "list" && item.type !== "table")
    return scalarOf(item, value, item.label, unit);
  if (value === null) return { value: [] };
  if (!Array.isArray(value)) return { problem: `${item.label}要写成数组` };
  if (item.type === "table") return rowsOf(item, value, unit);
  return value.every((entry) => entry === null || typeof entry === "string")
    ? { value: value.map((entry) => entry ?? "") }
    : { problem: `${item.label}的每一项都要写文字` };
}

/**
 * What a page asked to set, made what the site's own fields would hold —
 * whether that is right is said by the same rules as ever — or why none of
 * it is taken. A choice changed sets the others it does in those fields
 * (`follows`), but for those set along with it.
 */
export function paramsFromPage(
  params: readonly JudgeParam[],
  current: Values,
  given: unknown,
  unit: AmountUnit,
): { values: Values; follows: boolean } | { problem: string } {
  let asked: Values;
  try {
    // Plain data only: whatever else a message may carry is left out here.
    const text = JSON.stringify(given);
    if (new TextEncoder().encode(text).byteLength > MAX_BYTES)
      return { problem: "一次最多 16 KB" };
    asked = JSON.parse(text) as Values;
  } catch {
    return { problem: "要是能写成 JSON 的值" };
  }
  if (typeof asked !== "object" || asked === null || Array.isArray(asked))
    return { problem: "要写成 { 参数的 key: 值 }" };
  const taken: Values = {};
  const set: Values = {};
  for (const [key, value] of Object.entries(asked)) {
    const item = params.find((each) => each.key === key);
    if (!item)
      return { problem: `这个判定器没有 ${key.slice(0, 40)} 这个参数` };
    if (siteFills(item))
      return {
        problem: `${item.label}是${item.type === "key" ? "密钥" : "地址"}，只能在红包站上填`,
      };
    const read = readOne(item, value, unit);
    if ("problem" in read) return read;
    taken[key] = read.value;
    if (read.value !== (current[key] ?? null))
      Object.assign(set, Object.fromEntries(setBy(item, read.value, params)));
  }
  return {
    values: { ...set, ...taken },
    follows: Object.keys(set).some((key) => !Object.hasOwn(taken, key)),
  };
}
