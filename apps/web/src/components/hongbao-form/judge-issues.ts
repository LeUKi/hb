import {
  type AmountUnit,
  formatFullAmount,
  type JudgeDeclarations,
  type JudgeHongbaoRules,
  type JudgeParamProblem,
  LDC_UNIT,
} from "@hb/contracts";
import {
  hongbaoRuleProblems,
  keyParams,
  paramValues,
  readKeyValue,
  shownParams,
} from "../../../../../kit/runtime/params.mjs";
import { amountText, minorOf } from "../../lib/units";
import {
  cents,
  type FormState,
  type Issue,
  withDefaultTitle,
} from "./form-state";

// 判定器 on the 发红包 form (docs/judge-square-design.md §3, §4): its params
// held to what its version declares — by the same rules the site keeps,
// kit/runtime/params.mjs — and to its check(), and 发多少 to its ranges.

/**
 * Only the params this version declares, and of them those shown (§3.2:
 * a hidden one is null for the code; the draft keeps what was typed).
 */
export function declaredParams(
  declarations: JudgeDeclarations,
  params: Record<string, unknown>,
) {
  const shown = shownParams(declarations.params, params);
  return Object.fromEntries(
    Object.entries(params).filter(
      ([key]) =>
        shown.has(key) && declarations.params.some((item) => item.key === key),
    ),
  );
}

/**
 * 参数's strip (judge-square §6): the shown choices, switches, whole
 * numbers and amounts as filled — “标准 · 领满多少 2 LDC · 预计人数 20”.
 */
export function paramsLineOf(
  declarations: JudgeDeclarations,
  params: Record<string, unknown>,
  unit: AmountUnit = LDC_UNIT,
) {
  const shown = shownParams(declarations.params, params);
  return declarations.params
    .filter((item) => shown.has(item.key))
    .map((item) => {
      const value = params[item.key];
      if (item.type === "choice")
        return item.options.find((option) => option.value === value)?.label;
      if (item.type === "switch" && typeof value === "boolean")
        return `${item.label}${value ? "开" : "关"}`;
      if (item.type === "integer" && typeof value === "number")
        return `${item.label} ${value}`;
      if (
        item.type === "money" &&
        (typeof value === "number" || typeof value === "string") &&
        minorOf(value) !== null
      )
        return `${item.label} ${amountText(value, unit)}`;
      return undefined;
    })
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

/**
 * The 判定器's problems with the form: each param's (its declared rules,
 * then what check() said of these very params), and 发多少 outside its
 * ranges (§4: “这个判定器要求 1–10 份”), in the form's unit.
 */
export function judgeIssuesOf(
  form: FormState,
  declarations: JudgeDeclarations | null,
  checked: JudgeParamProblem[],
  /** The form's unit (useFormUnit): a 三方积分红包's 最小单位. */
  unit: AmountUnit = LDC_UNIT,
): Issue[] {
  if (form.mode !== "code" || !declarations) return [];
  const issues: Issue[] = [];
  const read = paramValues(
    declarations.params,
    declaredParams(declarations, form.judge.params),
  );
  const problems = "problems" in read ? read.problems : checked;
  for (const problem of problems)
    issues.push({
      field: `hb-param-${problem.key || declarations.params[0]?.key || ""}`,
      message: problem.message,
    });
  // 密钥 (docs/judge-key-design.md §3): one kept, or one typed as it may be.
  for (const item of keyParams(declarations.params)) {
    const typed = form.judge.keys[item.key]?.trim() ?? "";
    if (typed === "") {
      if (!form.judge.keysFilled.includes(item.key) && item.required !== false)
        issues.push({
          field: `hb-param-${item.key}`,
          message: `还没填${item.label}`,
        });
      continue;
    }
    const read = readKeyValue(item, typed);
    if ("problem" in read)
      issues.push({ field: `hb-param-${item.key}`, message: read.problem });
  }
  // Protocol 5 has no shares: only the pool's range still counts (multi-
  // prize §3.6). Its min and max count 最小单位, as its default does (§6,
  // the user 2026-11-14; third-party-points §10): in 分 here, and said in
  // the form's unit. LDC and 🐟 are step 1 (sweep 2026-11-21).
  const total = declarations.hongbao?.total;
  const rules =
    total && declarations.hongbao
      ? {
          ...declarations.hongbao,
          total: {
            ...total,
            ...(total.min !== undefined ? { min: total.min * unit.step } : {}),
            ...(total.max !== undefined ? { max: total.max * unit.step } : {}),
          },
        }
      : declarations.hongbao;
  for (const problem of hongbaoRuleProblems(
    rules,
    { count: null, total: cents(form.judge.total), minEach: null },
    {
      format: (minor) => formatFullAmount(minor, unit.step),
      unit: unit.unit,
    },
  ))
    issues.push({ field: "hb-code-total", message: problem.message });
  return issues;
}

/**
 * 三方积分 with a 判定器 whose version does not count in 最小单位 (meta.
 * points, docs/third-party-points-design.md §10): opening refuses it, so
 * 从哪发 says it in amber once both are picked. Not an Issue: a draft saves
 * whatever 从哪发 says (07 发多少; sweep 2026-11-21). False while the
 * version's declarations are not known.
 */
export function judgeRefusesPoints(
  form: FormState,
  declarations: JudgeDeclarations | null,
) {
  return (
    form.mode === "code" &&
    form.funding === "points" &&
    declarations !== null &&
    declarations.meta?.points !== true
  );
}

/**
 * Whether a 代码判定 one's 判定器 takes 加注 (meta.raise, docs/
 * raise-design.md §10): 允许加注 shows only then. While its version's
 * declarations are not known, one already on stays on; the server asks
 * again as it is saved.
 */
export function judgeTakesRaises(
  form: FormState,
  declarations: JudgeDeclarations | null,
) {
  return declarations === null
    ? form.allowRaise
    : declarations.meta?.raise === true;
}

/**
 * The 红包 试一试 and check() judge on (§6): its pool as filled in, else
 * the 判定器's default, else 1 LDC.
 */
export function triedHongbao(
  form: FormState,
  rules: JudgeHongbaoRules | null | undefined,
  /** A 三方积分红包's: the code counts its 最小单位. */
  points?: { name: string; unit: string; step: number; host: string },
) {
  return {
    title: withDefaultTitle(form).title,
    total:
      cents(form.judge.total) ??
      // The 判定器's default counts 最小单位 (meta.points); here 分.
      (rules?.total?.default !== undefined
        ? rules.total.default * (points?.step ?? 1)
        : undefined) ??
      Math.max(100, points?.step ?? 0),
    ...(points ? { points } : {}),
  };
}
