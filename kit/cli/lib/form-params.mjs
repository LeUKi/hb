// 用网页填参数 (docs/judge-wake-design.md §7.2) in the simulator: what the
// page is given of the params and what it may set, as the site's own form has
// it (apps/web/src/components/hongbao-form/page-params.ts and paramsFor in
// params-fields.tsx; scripts/test/judge-form-kit.test.ts holds the two to one).
import { formatUnits, PARAM_LIMITS } from "../../runtime/index.mjs";
import { bytesOf } from "./files.mjs";

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** 密钥 and 地址 never go to a page nor come from one: the site asks them. */
export const siteFills = (item) => item.type === "key" || item.type === "url";

/** What choosing `value` of a choice sets besides (选项联动). */
const setBy = (item, value) =>
  item.type === "choice"
    ? (item.options.find((option) => option.value === value)?.set ?? {})
    : {};

/** A new form's: what was given, else each default and what it sets. */
export function startValues(list, given = {}) {
  const values = {};
  for (const item of list) {
    if (item.type === "key") continue;
    if (item.default !== undefined) values[item.key] = item.default;
    else if (item.type === "list" || item.type === "table")
      values[item.key] = [];
  }
  for (const item of list)
    if (!Object.hasOwn(given, item.key))
      Object.assign(values, setBy(item, item.default));
  return { ...values, ...given };
}

/** The params as the page gets them: each of its own, null while not filled. */
export function valuesForPage(list, values) {
  return Object.fromEntries(
    list
      .filter((item) => !siteFills(item))
      .map((item) => {
        const value = values[item.key] ?? null;
        return [
          item.key,
          item.type === "table" && Array.isArray(value)
            ? value.map((row) =>
                Object.fromEntries(
                  item.columns.map(({ key }) => [key, row?.[key] ?? null]),
                ),
              )
            : value,
        ];
      }),
  );
}

/** Whether a text reads as an amount in its box ("1.5"). */
function isAmount(text, step) {
  const plain = /^\d{1,3}([,，]\d{3})+(\.\d*)?$/u.test(text.trim())
    ? text.trim().replace(/[,，]/gu, "")
    : text.trim();
  const [, whole, fraction = ""] =
    /^(0|[1-9]\d{0,13})(?:\.(\d{1,2}))?$/.exec(plain) ?? [];
  // No more decimals than the unit has.
  if (!whole || fraction.length > (step.split(".")[1] ?? "").length)
    return false;
  const units =
    Number(whole + fraction.padEnd(2, "0")) / Math.round(Number(step) * 100);
  return Number.isSafeInteger(units) && units > 0;
}

/**
 * A text, whole number, amount or time as its field would leave it: none its
 * field could not show again (once timed or opened, it is what shows them).
 */
function scalarOf(item, value, name, { unit, step }) {
  if (value === null) return { value: null };
  const typed = typeof value === "string";
  if (item.type === "integer" || item.type === "money")
    if (typed && value.trim() === "") return { value: null };
  if (item.type === "integer") {
    if (typed)
      return {
        value:
          /^-?\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value))
            ? Number(value)
            : value,
      };
    return Number.isSafeInteger(value)
      ? { value }
      : { problem: `${name}要写整数` };
  }
  if (item.type === "money") {
    const units = `多少个 ${formatUnits(1, step)} ${unit}`;
    // "50" in the site's own box is 50 LDC, and 50 here 0.50: a box's text
    // handed over as it is would be a hundred times what its page meant.
    // Text that is no amount is what a sender left there, given back.
    if (typed)
      return isAmount(value, step)
        ? { problem: `${name}是金额，要写数字，不能写文字：${units}` }
        : { value };
    if (!Number.isSafeInteger(value))
      return { problem: `${name}是金额，要写整数：${units}` };
    return Number.isSafeInteger(value * Math.round(Number(step) * 100))
      ? { value }
      : { problem: `${name}太大了` };
  }
  if (item.type === "time") {
    if (!Number.isSafeInteger(value))
      return { problem: `${name}是时间，要写毫秒数` };
    if (value < PARAM_LIMITS.timeFrom || value >= PARAM_LIMITS.timeUntil)
      return { problem: `${name}要在 2000–2100 年之间` };
    // To the minute, all its field can say.
    return { value: Math.floor(value / 60_000) * 60_000 };
  }
  return typed ? { value } : { problem: `${name}要写文字` };
}

function rowsOf(item, rows, units) {
  const taken = [];
  for (const [index, row] of rows.entries()) {
    const nth = `${item.label}第 ${index + 1} 行`;
    if (!isObject(row)) return { problem: `${nth}要写成 { 列的 key: 值 }` };
    const extra = Object.keys(row).find(
      (key) => !item.columns.some((column) => column.key === key),
    );
    if (extra !== undefined)
      return { problem: `${nth}没有 ${extra.slice(0, 40)} 这一列` };
    const kept = {};
    for (const column of item.columns) {
      const read = scalarOf(
        column,
        row[column.key] ?? null,
        `${nth}的${column.label}`,
        units,
      );
      if ("problem" in read) return read;
      kept[column.key] = read.value;
    }
    taken.push(kept);
  }
  return { value: taken };
}

function readItem(item, value, units) {
  if (item.type === "switch")
    return value === null || typeof value === "boolean"
      ? { value: value === true }
      : { problem: `${item.label}是开关，要写 true 或 false` };
  if (item.type !== "list" && item.type !== "table")
    return scalarOf(item, value, item.label, units);
  if (value === null) return { value: [] };
  if (!Array.isArray(value)) return { problem: `${item.label}要写成数组` };
  if (item.type === "table") return rowsOf(item, value, units);
  return value.every((entry) => entry === null || typeof entry === "string")
    ? { value: value.map((entry) => entry ?? "") }
    : { problem: `${item.label}的每一项都要写文字` };
}

/**
 * hb.setParams(given): `{ values, follows }`, what of the form changes —
 * whether it is right is said by the same rules as ever — and whether a
 * choice set others along with it; or `{ problem }`, and none of it is
 * taken. `units`: `{ unit, step }`, as hb.form() says them.
 */
export function paramsFromPage(list, current, given, units) {
  if (!isObject(given)) return { problem: "要写成 { 参数的 key: 值 }" };
  if (bytesOf(JSON.stringify(given)) > PARAM_LIMITS.bytes)
    return { problem: `一次最多 ${PARAM_LIMITS.bytes / 1024} KB` };
  const taken = {};
  const follow = {};
  for (const [key, value] of Object.entries(given)) {
    const item = list.find((each) => each.key === key);
    if (!item)
      return { problem: `这个判定器没有 ${key.slice(0, 40)} 这个参数` };
    if (siteFills(item))
      return {
        problem: `${item.label}是${item.type === "key" ? "密钥" : "地址"}，只能在红包站上填`,
      };
    const read = readItem(item, value, units);
    if ("problem" in read) return read;
    taken[key] = read.value;
    if (read.value !== (current[key] ?? null))
      Object.assign(follow, setBy(item, read.value));
  }
  return {
    values: { ...follow, ...taken },
    follows: Object.keys(follow).some((key) => !Object.hasOwn(taken, key)),
  };
}

/**
 * Times among `values` moved by `by` ms: simulate.json's day is played as
 * today, so what is ahead there is ahead of whoever fills the form too.
 */
export function movedBy(list, values, by) {
  const at = (value) => (Number.isSafeInteger(value) ? value + by : value);
  const moved = { ...values };
  for (const item of list) {
    const value = values[item.key];
    if (item.type === "time" && value !== undefined)
      moved[item.key] = at(value);
    const column = item.columns?.find(({ type }) => type === "time");
    if (column && Array.isArray(value))
      moved[item.key] = value.map((row) =>
        isObject(row) ? { ...row, [column.key]: at(row[column.key]) } : row,
      );
  }
  return moved;
}
