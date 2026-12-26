import {
  ACTIVITY_LIMITS,
  formatAmount,
  formatCount,
  parseUnitAmount,
  RAISE_LIMITS,
  type RaiseInput,
  type RaiseKind,
  raiseMinimum,
  raiseMinimumShares,
  ungroupDigits,
} from "@hb/contracts";
import type { HongbaoActivity, PublicView } from "./hongbao";
import { minorOf, shownAmount, typedAmount } from "./units";

// 加注弹窗's sums (docs/raise-design.md §1.1, §3.2): from the numbers on the
// page and what is typed, what it would take, and what is said under each
// field. The server works it out again as it arrives.

/** The 红包's numbers now. */
export type RaiseFacts = {
  mode: HongbaoActivity["mode"];
  draw: boolean;
  /** 代码判定: 奖池还剩, and no shares at all (§10). Null for the rest. */
  poolMinor: number | null;
  /** Shares nobody has taken yet (a draw: its 中奖名额). */
  left: number;
  shares: number;
  totalMinor: number;
  /** 固定均分: what each unclaimed share is now. */
  unitMinor: number | null;
  /** 限时开奖. */
  registered: number | null;
  limit: number | null;
  fillPool: boolean;
};

export function raiseFacts(
  activity: HongbaoActivity,
  view: PublicView,
): RaiseFacts {
  const { own } = activity;
  const draw = activity.mode === "timed_draw";
  const shares = own?.total ?? activity.shares;
  const taken =
    own?.claimed ??
    (view.quantity.kind === "exact" ? view.quantity.taken : shares);
  return {
    mode: activity.mode,
    draw,
    poolMinor:
      view.quantity.kind === "pool" ? (minorOf(view.quantity.left) ?? 0) : null,
    left: draw ? shares : Math.max(0, shares - taken),
    shares,
    totalMinor: minorOf(own?.totalAmount || activity.totalAmount) ?? 0,
    unitMinor:
      activity.mode === "fixed" ? minorOf(activity.unitAmount ?? "") : null,
    registered: own ? own.registered : (view.draw?.registered ?? null),
    limit: own ? own.limit : (view.draw?.limit ?? null),
    fillPool: activity.fillPool === true,
  };
}

/** What is typed, each field kept while the other 加法 is looked at. */
export type RaiseForm = {
  kind: RaiseKind;
  /** 加多少, or 固定均分's 每份加多少. */
  amount: string;
  count: string;
  /** 加名额's 一共多少. */
  total: string;
  /** 自定义金额's 每份金额, one a line. */
  lines: string;
};

export const emptyRaise: RaiseForm = {
  kind: "amount",
  amount: "",
  count: "",
  total: "",
  lines: "",
};

/** A request back in the form: one whose answer never came. */
export function raiseFormOf(
  input: RaiseInput | undefined,
  mode: HongbaoActivity["mode"],
): RaiseForm {
  if (!input) return emptyRaise;
  return {
    kind: input.kind,
    amount:
      input.kind === "amount" ? (input.perShare ?? input.amount ?? "") : "",
    count: input.count === undefined ? "" : String(input.count),
    // 固定均分's is worked out, not typed.
    total:
      input.kind === "shares" && mode !== "fixed" ? (input.amount ?? "") : "",
    lines: input.amounts?.join("\n") ?? "",
  };
}

export type RaiseField = "amount" | "count" | "total" | "lines";

type Ask = Pick<RaiseInput, "kind"> &
  Partial<Pick<RaiseInput, "amount" | "perShare" | "count" | "amounts">>;

export type RaisePlan = {
  /**
   * What is asked, as typed: the same ask again is the same request
   * (useKeptOnceRequest), so it does not depend on the page's numbers,
   * which move. Null while the text itself is missing or not a number.
   */
  ask: Ask | null;
  /** What rides along, worked out from the page's numbers (§3.3). */
  rest: Partial<Pick<RaiseInput, "amount" | "maxAmount">>;
  /**
   * What it takes from 🐟额 (固定均分加金额: at most). Null while something
   * is missing, or wrong by the numbers now: only with it may it go.
   */
  minor: number | null;
  errors: Partial<Record<RaiseField, string>>;
  hints: Partial<Record<RaiseField, string>>;
  /** The field the server's answer about the numbers goes under. */
  field: RaiseField;
};

const ldc = (minor: number) => shownAmount(minor).text;
const badAmount = "金额要大于 0，最多两位小数。";
const typedMinor = (text: string) => parseUnitAmount(typedAmount(text));

/** How many lines of 每份金额 are filled in. */
export const raiseLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

export function planRaise(facts: RaiseFacts, form: RaiseForm): RaisePlan {
  return form.kind === "amount"
    ? planAmount(facts, form)
    : planShares(facts, form);
}

function planAmount(facts: RaiseFacts, form: RaiseForm): RaisePlan {
  const typed = form.amount.trim() === "" ? null : typedMinor(form.amount);
  const fixed = facts.mode === "fixed";
  const minor = typed === null ? null : fixed ? typed * facts.left : typed;
  const code = facts.poolMinor !== null;
  const error =
    !facts.draw && !code && facts.left === 0
      ? "红包已经领完。"
      : form.amount.trim() === ""
        ? undefined
        : minor === null || !Number.isSafeInteger(minor)
          ? badAmount
          : minor < RAISE_LIMITS.minMinor
            ? "每笔加注至少 1 🐟。"
            : undefined;
  const hint = code
    ? "加进奖池，玩法和参数都不变。"
    : facts.draw
      ? "加进奖池，开奖时一起分。"
      : fixed
        ? `现在没领的 ${formatCount(facts.left)} 份${minor !== null && !error ? `，共扣 ${ldc(minor)} 🐟` : ""}。提交时没领的份数变少了，就按那时的份数少扣。`
        : `按比例加到没领的 ${formatCount(facts.left)} 份上，原来金额大的份加得多。`;
  const done = minor !== null && !error;
  return {
    ask:
      typed === null
        ? null
        : fixed
          ? { kind: "amount", perShare: formatAmount(typed) }
          : { kind: "amount", amount: formatAmount(typed) },
    rest: done && fixed ? { maxAmount: formatAmount(minor) } : {},
    minor: done ? minor : null,
    errors: error ? { amount: error } : {},
    hints: { amount: hint },
    field: "amount",
  };
}

/**
 * The number of shares typed (null while it is not one), whether or not it
 * is too many; `fits` is null then too.
 */
function countOf(
  facts: RaiseFacts,
  text: string,
): { value: number | null; fits: number | null; error?: string } {
  const room = Math.max(0, ACTIVITY_LIMITS.rewards - facts.shares);
  const clean = ungroupDigits(text.trim());
  const value = /^[1-9]\d*$/.test(clean) ? Number(clean) : null;
  if (room === 0)
    return {
      value,
      fits: null,
      error: `这个红包已经有 ${formatCount(ACTIVITY_LIMITS.rewards)} 份，不能再加名额。`,
    };
  if (clean === "") return { value, fits: null };
  if (value === null)
    return {
      value,
      fits: null,
      error: facts.draw ? "名额要填大于 0 的整数。" : "份数要填大于 0 的整数。",
    };
  return value > room
    ? {
        value,
        fits: null,
        error: `一个红包最多 ${formatCount(ACTIVITY_LIMITS.rewards)} 份，现在最多还能加 ${formatCount(room)} 份。`,
      }
    : { value, fits: value };
}

function planShares(facts: RaiseFacts, form: RaiseForm): RaisePlan {
  if (facts.mode === "fixed") return planFixedShares(facts, form);
  if (facts.mode === "custom") return planLines(facts, form);
  const { value, fits: count, error: countError } = countOf(facts, form.count);
  const least = count === null ? null : leastFor(facts, count);
  const typed = form.total.trim() === "" ? null : typedMinor(form.total);
  const totalError =
    form.total.trim() === ""
      ? undefined
      : typed === null
        ? badAmount
        : least !== null && count !== null && typed < least
          ? `${averageText(facts)}，${leastText(facts, count, least)}。`
          : undefined;
  const floor = `${averageText(facts)}${count !== null && least !== null ? `，${leastText(facts, count, least)}` : ""}。`;
  const hint = facts.draw
    ? `${floor}报名上限不变。${overLimitText(facts, count)}`
    : `这几份用这个红包的算法随机分。${floor}`;
  return {
    ask:
      value !== null && typed !== null
        ? { kind: "shares", count: value, amount: formatAmount(typed) }
        : null,
    rest: {},
    minor: count !== null && totalError === undefined ? typed : null,
    errors: {
      ...(countError ? { count: countError } : {}),
      ...(totalError ? { total: totalError } : {}),
    },
    hints: { total: hint },
    field: "total",
  };
}

function planFixedShares(facts: RaiseFacts, form: RaiseForm): RaisePlan {
  const { value, fits: count, error: countError } = countOf(facts, form.count);
  const unit = facts.unitMinor ?? 0;
  const fewest = unit > 0 ? raiseMinimumShares(unit) : 1;
  const error =
    countError ??
    (count !== null && count < fewest
      ? `每笔加注至少 1 🐟，这个红包至少加 ${formatCount(fewest)} 份。`
      : undefined);
  const minor = count !== null && unit > 0 && !error ? count * unit : null;
  return {
    ask: value !== null ? { kind: "shares", count: value } : null,
    rest: minor !== null ? { amount: formatAmount(minor) } : {},
    minor,
    errors: error ? { count: error } : {},
    hints: {
      count: `每份 ${ldc(unit)} LDC，和现在没领的一样${minor !== null ? `，共扣 ${ldc(minor)} 🐟` : ""}。`,
    },
    field: "count",
  };
}

function planLines(facts: RaiseFacts, form: RaiseForm): RaisePlan {
  const lines = raiseLines(form.lines);
  const { error: countError } = countOf(
    facts,
    lines.length > 0 ? String(lines.length) : "",
  );
  const minors = lines.map(typedMinor);
  const bad = minors.indexOf(null);
  const sum = minors.reduce<number>((total, minor) => total + (minor ?? 0), 0);
  const least = lines.length > 0 ? leastFor(facts, lines.length) : 0;
  const error =
    countError ??
    (lines.length === 0
      ? undefined
      : bad >= 0
        ? `第 ${bad + 1} 行不是有效金额（大于 0，最多两位小数）。`
        : !Number.isSafeInteger(sum)
          ? badAmount
          : sum < least
            ? `${averageText(facts)}，${leastText(facts, lines.length, least)}。`
            : undefined);
  return {
    ask:
      lines.length > 0 && bad < 0
        ? {
            kind: "shares",
            amounts: minors.map((minor) => formatAmount(minor ?? 0)),
          }
        : null,
    rest: {},
    minor: lines.length > 0 && !error ? sum : null,
    errors: error ? { lines: error } : {},
    hints: {
      lines: `${lines.length === 0 ? "一行一份" : `${formatCount(lines.length)} 份，共 ${ldc(sum)} 🐟`}。${averageText(facts)}，新加的平均不能比它低。`,
    },
    field: "lines",
  };
}

const leastFor = (facts: RaiseFacts, shares: number) =>
  raiseMinimum({
    totalMinor: facts.totalMinor,
    totalCount: Math.max(1, facts.shares),
    shares,
  });

/** "现在平均每份 10.00 LDC"; a draw's, "现在平均每个名额 33.33 LDC". */
function averageText(facts: RaiseFacts) {
  // Rounded as the server's answer is (raise-service.ts).
  const each = Math.round(facts.totalMinor / Math.max(1, facts.shares));
  return `现在平均${facts.draw ? "每个名额" : "每份"} ${ldc(each)} LDC`;
}

const leastText = (facts: RaiseFacts, shares: number, least: number) =>
  `加 ${formatCount(shares)} ${facts.draw ? "个" : "份"}至少要 ${ldc(least)} 🐟`;

/** More 名额 than may sign up: where the money of the rest goes. */
function overLimitText(facts: RaiseFacts, count: number | null) {
  const { limit } = facts;
  if (limit === null || count === null || facts.shares + count <= limit)
    return "";
  return facts.fillPool
    ? `报名上限 ${formatCount(limit)} 人，名额比它多时，奖池由中奖的人分完。`
    : `报名上限 ${formatCount(limit)} 人，多出来的名额没有人能中，那部分退回红包作者。`;
}

/** The confirmation's question, from the request as it goes (§3.3). */
export function raiseQuestion(
  input: Omit<RaiseInput, "requestId">,
  draw: boolean,
) {
  const shown = (amount: string | undefined) => shownAmount(amount ?? "").text;
  if (input.kind === "amount")
    return input.perShare === undefined
      ? `加金额 ${shown(input.amount)} 🐟？`
      : `每份加 ${shown(input.perShare)} LDC，最多扣 ${shown(input.maxAmount)} 🐟？`;
  const shares = input.amounts?.length ?? input.count ?? 0;
  const total = input.amounts
    ? ldc(input.amounts.reduce((sum, each) => sum + (minorOf(each) ?? 0), 0))
    : shown(input.amount);
  return draw
    ? `加中奖名额 ${formatCount(shares)} 个，共扣 ${total} 🐟？`
    : `加名额 ${formatCount(shares)} 份，共扣 ${total} 🐟？`;
}
