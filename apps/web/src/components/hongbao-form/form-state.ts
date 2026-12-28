import {
  ACTIVITY_LIMITS,
  type ActivityInput,
  type AmountUnit,
  amountToMinor,
  boundedMeanLimits,
  CLAIM_BLOCK_LIMITS,
  CLAIM_SCOPE_LIMITS,
  type ClaimBlocked,
  type ClaimScope,
  DEADLINE_MAX_DAYS,
  DEADLINE_MAX_MS,
  DEFAULT_DRAW_COUNTDOWN_SECONDS,
  formatAmount,
  formatCount,
  formatWholeAmount,
  type HumanCheckMethod,
  JUDGE_LIMITS,
  JUDGE_NAME_LIMITS,
  type JudgeDeclarations,
  type JudgeHongbaoRules,
  type JudgeNetworkEntry,
  type JudgeParam,
  type JudgeSource,
  type JudgeVersions,
  LDC_UNIT,
  type LdcMoney,
  type ManagedActivity,
  normalizePageUrl,
  normalizeTopicLink,
  PAYOUT_SAFE_SHARE_MINOR,
  pageUrlProblem,
  payoutShareCap,
  sameBlocked,
  sameLdcMoney,
  sameNamedPerson,
  TRUST_LEVEL_MAX,
  TRUST_LEVEL_MIN,
  ungroupDigits,
} from "@hb/contracts";
import { readAddress } from "../../../../../kit/runtime/network.mjs";
import { pageOf } from "../../../../../kit/runtime/params.mjs";
import { durationOfSeconds } from "../../lib/hongbao";
import { localInput } from "../../lib/local-time";
import { inspectPassword } from "../../lib/password-rules";
import { amountText, inputAmount } from "../../lib/units";
import { noVersions } from "./judge-versions";

// The 发红包 flow (/new) and the sender's 📝 编辑: one state shape, its
// checks, and the conversion to and from production's ActivityInput. Limits
// follow production's contracts (ACTIVITY_LIMITS, LDC amounts);
// docs/redesign/07 §5 has the reasoning.

export const LIMITS = {
  title: 100,
  passwords: ACTIVITY_LIMITS.passwords,
  shares: 1000,
  info: 10_000,
} as const;

export type RewardMode = LdcMoney["mode"];
export type Algorithm = "double_mean" | "bounded_mean";
/** Seconds only for a timed draw's countdown: a deadline is in minutes. */
export type TimeUnit = "seconds" | "minutes" | "hours" | "days";

export type FormState = {
  title: string;
  /**
   * 从哪发: the merchant pays each claim, 🐟额 (balance-design §14), or a
   * 三方积分 (docs/third-party-points-design.md §8), pointsSystemId's.
   */
  funding: "merchant" | "balance" | "points";
  pointsSystemId: string;
  mode: RewardMode;
  fixed: { unit: string; count: string };
  random: { total: string; count: string; algorithm: Algorithm };
  custom: { lines: string; order: "sequential" | "random" };
  draw: {
    pool: string;
    winners: string;
    /** 报名上限; empty = no limit. */
    limit: string;
    algorithm: Algorithm;
    /** 人数不足时发完奖池. */
    fillPool: boolean;
  };
  /**
   * 代码判定 (docs/programmable-hongbao-design.md): a pool (protocol 5 has
   * no shares), then the prompt, judge.js and tests.json as pasted, and the
   * versions deployed (§5 版本, 换回: judge-versions.ts).
   */
  judge: {
    total: string;
    /**
     * A draft saved before protocol 5 had 份数 and 每份至少; they no longer
     * count (docs/multi-prize-design.md §4.2), and the form says so.
     */
    sharesBefore: boolean;
    prompt: string;
    code: string;
    tests: string;
    versions: JudgeVersions;
    /**
     * 判定器 (docs/judge-square-design.md §1): the one the code is written
     * in or picked from (null until the first deploy makes it), its name
     * and line as typed, and the params filled (§3), as the form holds
     * them: text as typed, money in LDC.
     */
    judgeId: string | null;
    name: string;
    description: string;
    params: Record<string, unknown>;
    /**
     * 密钥 (docs/judge-key-design.md §3): those the server keeps (names
     * only, never what) and what is typed to keep or change, sent once.
     */
    keysFilled: string[];
    keys: Record<string, string>;
    /** Another's 判定器 picked from the 广场 (§15.3); null for one's own. */
    borrowed: BorrowedJudge | null;
  };
  /** Not asked for 代码判定, which its code judges. */
  participation: "password" | "direct";
  passwords: string[];
  /**
   * 首页领取 off (07 §6): its 口令 match only on its own page, and it joins
   * 红包广场 so it can be found. Every 口令红包 counts attempts anyway.
   */
  pageOnly: boolean;
  /** When it closes (or, for a timed draw, the latest draw time). */
  timing: {
    kind: "duration" | "at";
    value: string;
    unit: TimeUnit;
    /** datetime-local value. */
    at: string;
  };
  beforeInfo: string;
  afterClaimInfo: string;
  afterEndInfo: string;
  topic: string;
  /** 附带网页 (docs/attached-page-design.md): an https page; empty for none. */
  page: string;
  /** Opened as the 红包 page is entered (§2.7). */
  pageAutoOpen: boolean;
  listed: boolean;
  /** 允许用令牌领 (docs/personal-token-design.md §8): on unless turned off. */
  allowTokens: boolean;
  /**
   * 允许加注 (docs/raise-design.md §3.8) as chosen; raiseAllowed says
   * whether it stands with the rest of the form.
   */
  allowRaise: boolean;
  /**
   * 对方没有 Credit 账户时，改发到对方的🐟额 (docs/claim-convert-design.md
   * §8.1) as chosen; convertApplies says whether it is for this 红包.
   */
  convertToBalance: boolean;
  /**
   * 「单份可以超过 800 LDC」 (docs/payout-cap-design.md §1): a 商户直发
   * 红包's 每人上限 is 2000 LDC instead of 800.
   */
  largeShares: boolean;
  quantity: "exact" | "fuzzy";
  /** 领取前人机验证: a check in a dialog before each claim or sign-up. */
  humanCheck: boolean;
  /** Which check (docs/cap-design.md); Cap unless chosen otherwise. */
  humanCheckMethod: HumanCheckMethod;
  /** 领取范围 (docs/claim-scope-design.md): everyone, or by 等级 and/or by name. */
  scope: ScopeForm;
  /** 黑名单 (docs/claim-blocklist-design.md): who may not, whatever the range says. */
  blocked: ScopePerson[];
};

/**
 * 判定器带的附带网页 for these params (judge-page §4): `meta.page`, or under
 * the 地址参数 it names as that reads so far (docs/judge-address-design.md
 * §4); null without one, or while it does not read as an address.
 */
export function carriedPage(
  meta: JudgeDeclarations["meta"] | undefined,
  params: Readonly<Record<string, unknown>>,
) {
  const page = meta?.page;
  if (!page) return null;
  if (typeof page === "string") return normalizePageUrl(page);
  const read = readAddress(params[page.param]);
  if (!("address" in read)) return null;
  return normalizePageUrl(pageOf(meta, { [page.param]: read.address }) ?? "");
}

/**
 * Another's 判定器 in a draft (docs/judge-square-design.md §15.3, §15.4):
 * its version, whose it is and how it stands, what that version declares,
 * and the 联网 addresses its sender confirmed — those written in its code;
 * an 地址参数 is their own (docs/judge-address-design.md §4). Its code is
 * public; its tests are never here.
 */
export type BorrowedJudge = {
  n: number;
  source: Omit<JudgeSource, "declarations" | "network">;
  declarations: JudgeDeclarations | null;
  network: JudgeNetworkEntry[] | null;
  networkAck: string[] | null;
};

/** Someone added to 指定的人 or 黑名单: their face and ID once found. */
export type ScopePerson = {
  username: string;
  /** 黑名单 is sent with it; 指定的人's is the server's to note. */
  linuxDoId?: string | null;
  displayName?: string;
  avatarUrl?: string | null;
  /** Found here when added: false shows they will be known by name. */
  known?: boolean;
};

export type ScopeForm = {
  limited: boolean;
  /** The 信任等级 picked, low to high; none: not by level. */
  levels: number[];
  users: ScopePerson[];
};

export const modeLabels: Record<RewardMode, string> = {
  fixed: "固定均分",
  random: "拼手气",
  custom: "自定义金额",
  timed_draw: "限时开奖",
  code: "代码判定",
};

export const unitLabels: Record<TimeUnit, string> = {
  seconds: "秒",
  minutes: "分钟",
  hours: "小时",
  days: "天",
};

const unitMs: Record<TimeUnit, number> = {
  seconds: 1_000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
};

/**
 * Another unit for the same length of time: 24 小时 is 1 天. One that is not
 * whole in it keeps its number: 3 typed before 天 was picked is 3 天.
 */
export function withTimeUnit(
  timing: FormState["timing"],
  unit: TimeUnit,
): FormState["timing"] {
  const typed = timing.value.trim();
  const value = (Number(typed) * unitMs[timing.unit]) / unitMs[unit];
  const whole = /^\d+$/.test(typed) && value > 0 && Number.isSafeInteger(value);
  return { ...timing, unit, value: whole ? String(value) : timing.value };
}

type Length = Pick<FormState["timing"], "value" | "unit">;
const sameLength = (a: Length, b: Length) =>
  a.value === b.value && a.unit === b.unit;

/**
 * Units tried one after another: back at the one it was typed in, it is
 * what was typed (36 小时 → 36 天 → 36 小时, not 864). `kept` is that and
 * what this last put there; anything else there since starts anew.
 */
export function switchTimeUnit(
  timing: FormState["timing"],
  unit: TimeUnit,
  kept: { typed: Length; put: Length } | null,
) {
  const typed =
    kept && sameLength(kept.put, timing)
      ? kept.typed
      : { value: timing.value, unit: timing.unit };
  const next =
    unit === typed.unit ? { ...timing, ...typed } : withTimeUnit(timing, unit);
  return { timing: next, kept: { typed, put: next } };
}

/** A new 红包: 拼手气, empty amounts, one empty 口令, open for 24 hours. */
export function emptyForm(now = Date.now()): FormState {
  return {
    title: "",
    funding: "merchant",
    pointsSystemId: "",
    mode: "random",
    fixed: { unit: "", count: "" },
    random: { total: "", count: "", algorithm: "double_mean" },
    custom: { lines: "", order: "sequential" },
    draw: {
      pool: "",
      winners: "",
      limit: "",
      algorithm: "double_mean",
      fillPool: true,
    },
    judge: {
      total: "",
      sharesBefore: false,
      prompt: "",
      code: "",
      tests: "",
      versions: noVersions(),
      judgeId: null,
      name: "",
      description: "",
      params: {},
      keysFilled: [],
      keys: {},
      borrowed: null,
    },
    participation: "password",
    passwords: [""],
    pageOnly: false,
    timing: {
      kind: "duration",
      value: "24",
      unit: "hours",
      at: localInput(now + unitMs.days),
    },
    beforeInfo: "",
    afterClaimInfo: "",
    afterEndInfo: "",
    topic: "",
    page: "",
    pageAutoOpen: false,
    listed: false,
    allowTokens: true,
    allowRaise: false,
    convertToBalance: false,
    humanCheck: false,
    humanCheckMethod: "cap",
    largeShares: false,
    quantity: "exact",
    scope: {
      limited: false,
      levels: [],
      users: [],
    },
    blocked: [],
  };
}

/** The 领取范围 as saved, or none (everyone). */
export function scopeInputOf(form: FormState): ClaimScope | undefined {
  const { scope } = form;
  if (!scope.limited || (scope.levels.length === 0 && scope.users.length === 0))
    return undefined;
  return {
    ...(scope.levels.length > 0 ? { levels: scope.levels } : {}),
    ...(scope.users.length > 0
      ? {
          users: scope.users.map((user) => ({
            username: user.username,
            linuxDoId: null,
          })),
        }
      : {}),
  };
}

/** A saved 黑名单 as the form holds it. */
export function blockedFormOf(blocked: ClaimBlocked = []): ScopePerson[] {
  return blocked.map((user) => ({
    username: user.username,
    linuxDoId: user.linuxDoId,
    known: user.linuxDoId !== null,
  }));
}

/** The 黑名单 of the 红包 a form is open on. */
export type SavedBlocked = {
  /** As the form started from, or last saved it. */
  before: ScopePerson[];
  /** As last read: it may have been changed elsewhere since. */
  now: ClaimBlocked | undefined;
};

/**
 * 黑名单 as sent (docs/claim-blocklist-design.md §7). 📝 reads its 红包
 * again while the form stays as it is, so a list left alone here goes back
 * as last read: the form's own may be out of date, and would undo a change
 * made elsewhere. An empty list takes everyone off; a new 红包 with none
 * says nothing of it.
 */
export function blockedInputOf(
  form: FormState,
  saved?: SavedBlocked,
): ClaimBlocked | undefined {
  const sent = (people: ScopePerson[]): ClaimBlocked =>
    people.map(({ username, linuxDoId }) => ({
      username,
      linuxDoId: linuxDoId ?? null,
    }));
  const typed = sent(form.blocked);
  if (!saved) return typed.length > 0 ? typed : undefined;
  return sameBlocked(typed, sent(saved.before)) ? saved.now : typed;
}

/**
 * On 黑名单 and among 指定的人 both: the 黑名单 wins. `named`: those of a
 * range that is fixed by now, as saved; the form has no ID for them.
 */
export function blockedAndNamed(
  form: FormState,
  named: readonly { username: string; linuxDoId?: string | null }[] = form.scope
    .limited
    ? form.scope.users
    : [],
) {
  return form.blocked.filter((person) =>
    named.some((user) => sameNamedPerson(user, person)),
  );
}

/**
 * 允许加注 is for 🐟额红包, whatever the 玩法 (raise-design §2); for 代码判定,
 * `judgeRaises`: its 判定器 takes 加注 (judge-issues.ts).
 */
export function raiseApplies(form: FormState, judgeRaises: boolean) {
  return form.funding === "balance" && (form.mode !== "code" || judgeRaises);
}

/** 允许加注 as it stands: never with 模糊, which 每份加多少 would tell. */
export function raiseAllowed(form: FormState, judgeRaises: boolean) {
  return (
    form.allowRaise &&
    raiseApplies(form, judgeRaises) &&
    form.quantity === "exact"
  );
}

/**
 * The form as it is sent, its 允许加注 as it stands (raise-design §3.8).
 * With the site's switch off the setting is not shown, so nothing hidden is
 * refused: a saved 红包 keeps its own, a new one (a copy too) has it off.
 */
export function withRaiseSent(
  form: FormState,
  offered: boolean,
  saved: boolean,
  judgeRaises: boolean,
): FormState {
  return {
    ...form,
    allowRaise: raiseAllowed(
      offered ? form : { ...form, allowRaise: saved },
      judgeRaises,
    ),
  };
}

/** 改发到对方的🐟额 is for 商户直发 LDC, whatever the 玩法 (§8.1). */
export function convertApplies(form: FormState) {
  return form.funding === "merchant";
}

/**
 * The form as it is sent, its 改发到🐟额 as it shows (claim-convert §8.1):
 * hidden (another 从哪发, or the site's switch off), an on would go along
 * unseen and could not be turned off once opened.
 */
export function withConvertSent(form: FormState, offered: boolean): FormState {
  return {
    ...form,
    convertToBalance: offered && convertApplies(form) && form.convertToBalance,
  };
}

/** A timed draw's default: the latest draw 180 seconds after opening. */
export function drawTiming(form: FormState): FormState["timing"] {
  return {
    ...form.timing,
    kind: "duration",
    value: String(DEFAULT_DRAW_COUNTDOWN_SECONDS),
    unit: "seconds",
  };
}

/**
 * Another 玩法: a timed draw counts to its draw time, the others to a
 * deadline. Leaving 代码判定, 首页领取 off and 加入红包广场 go back to how
 * a 红包 starts: a 代码判定 one saves them forced on (contracts), so a
 * draft or copy of one reads them back on, and nobody chose them for the
 * new 玩法 — both are fixed once it opens (sweep 2026-11-21).
 */
export function withMode(form: FormState, mode: RewardMode): FormState {
  if (mode === form.mode) return form;
  const start = emptyForm();
  return {
    ...form,
    mode,
    ...(form.mode === "code"
      ? { pageOnly: start.pageOnly, listed: start.listed }
      : {}),
    timing:
      mode === "timed_draw"
        ? drawTiming(form)
        : form.mode === "timed_draw"
          ? start.timing
          : form.timing,
  };
}

// ── Amounts ───────────────────────────────────────────────────────────

const amountPattern = /^(0|[1-9]\d{0,13})(\.\d{1,2})?$/;

/**
 * An LDC amount in cents, or null when it is not a valid positive amount;
 * one copied off a page has its thousands separators.
 */
export function cents(value: string): number | null {
  const text = ungroupDigits(value.trim());
  if (!amountPattern.test(text)) return null;
  const [whole = "0", fraction = ""] = text.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return result > 0 && Number.isSafeInteger(result) ? result : null;
}

/** 报名上限: any positive whole number (contracts set no other cap). */
function positiveInteger(value: string) {
  const text = ungroupDigits(value.trim());
  if (!/^\d+$/.test(text)) return null;
  const result = Number(text);
  return result >= 1 && Number.isSafeInteger(result) ? result : null;
}

export function count(value: string) {
  const text = ungroupDigits(value.trim());
  if (!/^\d+$/.test(text)) return null;
  const result = Number(text);
  return result >= 1 && result <= LIMITS.shares ? result : null;
}

export function customLines(form: FormState) {
  return form.custom.lines
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** The pool and the number of shares (or winners), when they are valid. */
export function plan(form: FormState) {
  switch (form.mode) {
    case "fixed": {
      const unit = cents(form.fixed.unit);
      const shares = count(form.fixed.count);
      return {
        total: unit !== null && shares !== null ? unit * shares : null,
        shares,
        unit,
      };
    }
    case "random":
      return {
        total: cents(form.random.total),
        shares: count(form.random.count),
        unit: null,
      };
    case "custom": {
      const lines = customLines(form).map(cents);
      const valid = lines.length > 0 && lines.every((line) => line !== null);
      return {
        total: valid
          ? lines.reduce<number>((sum, line) => sum + (line ?? 0), 0)
          : null,
        shares: lines.length || null,
        unit: null,
      };
    }
    case "timed_draw":
      return {
        total: cents(form.draw.pool),
        shares: count(form.draw.winners),
        unit: null,
      };
    // Protocol 5: no shares, only the pool (multi-prize §4.2).
    case "code":
      return { total: cents(form.judge.total), shares: null, unit: null };
  }
}

/**
 * The range one 拼手气 share can take, in cents, as production states it:
 * fixed only for 均值上下 50% (contracts' boundedMeanLimits). 二倍均值
 * draws each share from what is left, so it has no fixed range — except
 * a single share, which is the whole amount.
 */
export function randomRange(
  total: number,
  shares: number,
  algorithm: Algorithm,
  /** 三方积分's 最小单位 in 分: split as so many steps (§2). */
  step = 1,
  /** 每人上限 in 分, when the split has one (docs/payout-cap-design.md §1). */
  cap: number | null = null,
): [number, number] | null {
  if (shares === 1) return [total, total];
  if (algorithm !== "bounded_mean") return null;
  if (total % step !== 0 || total / step < shares) return null;
  if (cap !== null && total > cap * shares) return null;
  const { min, max } = boundedMeanLimits(
    total / step,
    shares,
    cap === null ? null : Math.floor(cap / step),
  );
  return [min * step, max * step];
}

// ── Title ─────────────────────────────────────────────────────────────

/**
 * The title a 红包 gets when none is typed: what it is and how many. Not
 * "<name>的红包": the cover says that already, above the title.
 */
export function defaultTitle(form: FormState) {
  const { shares } = plan(form);
  switch (form.mode) {
    case "random":
      return shares ? `拼手气红包 · ${shares} 份` : "拼手气红包";
    case "fixed":
      return shares ? `均分红包 · ${shares} 份` : "均分红包";
    case "custom":
      return shares ? `红包 · ${shares} 份` : "红包";
    case "timed_draw":
      return shares ? `限时开奖 · ${shares} 个名额` : "限时开奖";
    case "code":
      return "代码判定";
  }
}

/** The form as it is sent: an empty title becomes the default one. */
export function withDefaultTitle(form: FormState): FormState {
  return form.title.trim() ? form : { ...form, title: defaultTitle(form) };
}

// ── Topic links ───────────────────────────────────────────────────────

/**
 * A LINUX DO topic or reply link, by production's rules (with or without a
 * slug, reply number optional), as https://linux.do/t/<topic>/<post>.
 */
export function normalizeTopic(raw: string) {
  const text = raw.trim();
  if (!text) return { ok: true as const, value: "" };
  const link = normalizeTopicLink(
    /^https?:\/\//iu.test(text) ? text : `https://${text}`,
  );
  if (!link) return { ok: false as const, value: text };
  return {
    ok: true as const,
    value: link.topicUrl,
    topicId: link.topicId,
    postNumber: link.postNumber,
  };
}

// ── Checks ────────────────────────────────────────────────────────────

export type Issue = {
  field: string;
  message: string;
  /** What check() said: a draft saves with it (docs/judge-wake-design.md §7). */
  checked?: true;
};

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

/** Every problem, in form order. `field` is the id of the control. */
/**
 * A 口令's problem as the form says it. The form has no red marks: its fix
 * for unusable characters is the 优化 button beside the field.
 */
function passwordProblem({
  invalidCount,
  length,
}: ReturnType<typeof inspectPassword>) {
  if (invalidCount > 0)
    return `有 ${invalidCount} 个不能用的字符，点“优化”去掉`;
  if (length < 6) return `还差 ${6 - length} 个字，至少 6 个字`;
  return `现在有 ${length} 个字，最多 ${ACTIVITY_LIMITS.passwordMaxCharacters} 个字`;
}

export function issuesOf(
  form: FormState,
  now = Date.now(),
  /** LDC, or the chosen 三方积分's (docs/third-party-points-design.md §2). */
  money: AmountUnit = LDC_UNIT,
  /** Opened or timed: its amounts are as saved, 每人上限 or not. */
  fixed = false,
  /** When it opens: the time 定时开放 chose, or at once. */
  opensAt = now,
): Issue[] {
  const issues: Issue[] = [];
  const add = (field: string, message: string) =>
    issues.push({ field, message });
  const step = money.step;
  const least = amountText(step, money);
  // Whole steps of the 最小单位: nothing to say for LDC (step 1).
  const offStep = (value: number | null) =>
    value !== null && step > 1 && value % step !== 0;
  if (form.funding === "points" && !form.pointsSystemId)
    add("hb-points", "请选择用哪个积分");
  const title = form.title.trim();
  if (!title) add("hb-title", "请填写红包标题");
  else if (Array.from(title).length > LIMITS.title)
    add("hb-title", `标题最多 ${LIMITS.title} 个字`);

  const { total, shares } = plan(form);
  switch (form.mode) {
    case "fixed":
      if (cents(form.fixed.unit) === null)
        add("hb-fixed-unit", "每份金额要大于 0，最多两位小数");
      else if (offStep(cents(form.fixed.unit)))
        add("hb-fixed-unit", `每份要是 ${least} 的整数倍`);
      if (count(form.fixed.count) === null)
        add(
          "hb-fixed-count",
          `份数要在 1 到 ${formatCount(LIMITS.shares)} 之间`,
        );
      break;
    case "random":
      if (cents(form.random.total) === null)
        add("hb-random-total", "总额要大于 0，最多两位小数");
      if (count(form.random.count) === null)
        add(
          "hb-random-count",
          `份数要在 1 到 ${formatCount(LIMITS.shares)} 之间`,
        );
      else if (offStep(total))
        add("hb-random-total", `总额要是 ${least} 的整数倍`);
      else if (total !== null && shares !== null && total < shares * step)
        add("hb-random-total", `总额不够分：每份至少 ${least}`);
      break;
    case "custom": {
      const lines = customLines(form);
      if (lines.length === 0) add("hb-custom-lines", "至少填写一份金额");
      else if (lines.length > LIMITS.shares)
        add("hb-custom-lines", `最多 ${formatCount(LIMITS.shares)} 份`);
      else {
        const bad = lines.findIndex((line) => cents(line) === null);
        const odd = lines.findIndex((line) => offStep(cents(line)));
        if (bad >= 0)
          add(
            "hb-custom-lines",
            `第 ${bad + 1} 行不是有效金额（大于 0，最多两位小数）`,
          );
        else if (odd >= 0)
          add("hb-custom-lines", `第 ${odd + 1} 行要是 ${least} 的整数倍`);
      }
      break;
    }
    case "timed_draw":
      if (cents(form.draw.pool) === null)
        add("hb-draw-pool", "奖池要大于 0，最多两位小数");
      if (count(form.draw.winners) === null)
        add(
          "hb-draw-winners",
          `获奖名额要在 1 到 ${formatCount(LIMITS.shares)} 之间`,
        );
      else if (offStep(total))
        add("hb-draw-pool", `奖池要是 ${least} 的整数倍`);
      else if (total !== null && shares !== null && total < shares * step)
        add("hb-draw-pool", `奖池不够分：每个名额至少 ${least}`);
      if (form.draw.limit.trim() && positiveInteger(form.draw.limit) === null)
        add("hb-draw-limit", "报名上限要是正整数，或者留空不限");
      break;
    case "code": {
      if (total === null) add("hb-code-total", "总奖池要大于 0，最多两位小数");
      else if (offStep(total))
        add("hb-code-total", `总奖池要是 ${least} 的整数倍`);
      if (
        Array.from(form.judge.prompt.trim()).length >
        JUDGE_LIMITS.promptCharacters
      )
        add(
          "hb-code-prompt",
          `领取时的提示最多 ${JUDGE_LIMITS.promptCharacters} 个字`,
        );
      if (Array.from(form.judge.name.trim()).length > JUDGE_NAME_LIMITS.name)
        add("hb-judge-name", `名字最多 ${JUDGE_NAME_LIMITS.name} 个字`);
      if (
        Array.from(form.judge.description.trim()).length >
        JUDGE_NAME_LIMITS.description
      )
        add(
          "hb-judge-description",
          `说明最多 ${JUDGE_NAME_LIMITS.description} 个字`,
        );
      if (!form.judge.code.trim()) add("hb-code-code", "先挑一个判定器");
      else if (bytes(form.judge.code) > JUDGE_LIMITS.codeBytes)
        add("hb-code-code", `代码超过 ${JUDGE_LIMITS.codeBytes / 1024} KB`);
      if (bytes(form.judge.tests) > JUDGE_LIMITS.testsBytes)
        add("hb-code-tests", `测试超过 ${JUDGE_LIMITS.testsBytes / 1024} KB`);
      break;
    }
  }

  if (form.mode !== "code" && form.participation === "password") {
    const filled = form.passwords.map((item) => item.trim());
    if (filled.every((item) => !item)) add("hb-password-0", "至少填写一个口令");
    filled.forEach((item, index) => {
      if (!item) return;
      const inspection = inspectPassword(item);
      if (!inspection.valid)
        add(
          `hb-password-${index}`,
          `口令 ${index + 1}：${passwordProblem(inspection)}`,
        );
      else if (filled.indexOf(item) !== index)
        add(`hb-password-${index}`, `口令 ${index + 1} 和前面的重复了`);
    });
  }

  if (form.timing.kind === "duration") {
    const value = Number(form.timing.value);
    if (!/^\d+$/.test(form.timing.value.trim()) || value < 1)
      add("hb-timing-value", "时长要是正整数");
  } else {
    const at = new Date(form.timing.at).getTime();
    if (!Number.isFinite(at) || at <= now)
      add(
        "hb-timing-at",
        form.mode === "timed_draw"
          ? "开奖时间要晚于现在"
          : "截止时间要晚于现在",
      );
  }
  // Every 红包 ends (docs/send-quota-design.md §7).
  if (!fixed && durationMs(form, opensAt) > DEADLINE_MAX_MS)
    add(
      form.timing.kind === "duration" ? "hb-timing-value" : "hb-timing-at",
      `最长 ${DEADLINE_MAX_DAYS} 天`,
    );

  for (const [field, label, text] of [
    ["hb-before-info", "红包说明", form.beforeInfo],
    ["hb-after-claim-info", "领取后附言", form.afterClaimInfo],
    ["hb-after-end-info", "结束说明", form.afterEndInfo],
  ] as const)
    if (Array.from(text).length > LIMITS.info)
      add(field, `${label}最多 ${formatCount(LIMITS.info)} 个字`);

  if (!normalizeTopic(form.topic).ok)
    add("hb-topic", "请填写 LINUX DO 帖子或回复的链接");
  const pageProblem = pageUrlProblem(form.page);
  if (pageProblem) add("hb-page", pageProblem);

  const { scope } = form;
  if (scope.limited) {
    if (scope.levels.length === 0 && scope.users.length === 0)
      add("hb-scope", "至少选一项：指定的人，或按等级");
    else if (scope.levels.length === TRUST_LEVEL_MAX - TRUST_LEVEL_MIN + 1)
      add("hb-scope-levels", "等级全选就等于所有人");
    if (scope.users.length > CLAIM_SCOPE_LIMITS.users)
      add("hb-scope-user", `最多指定 ${CLAIM_SCOPE_LIMITS.users} 人`);
  }
  // 黑名单 (docs/claim-blocklist-design.md §4): opened or timed, the range
  // is fixed and someone named may be blocked; a draft says one or the other.
  const both = fixed ? [] : blockedAndNamed(form);
  if (form.blocked.length > CLAIM_BLOCK_LIMITS.users)
    add("hb-blocked-user", `黑名单最多 ${CLAIM_BLOCK_LIMITS.users} 人`);
  else if (both.length > 0)
    add(
      "hb-blocked-user",
      `${both
        .slice(0, 3)
        .map((person) => `@${person.username}`)
        .join("、")} ${
        both.length > 3 ? `等 ${both.length} 人` : ""
      }也在“指定的人”里，从其中一边去掉才能保存。`,
    );
  // 每人上限 (docs/payout-cap-design.md §1), on amounts that are otherwise
  // fine; one opened or timed keeps what it saved.
  const cap = fixed ? null : formShareCap(form);
  const free = (field: string) =>
    !issues.some((issue) => issue.field === field);
  if (cap !== null) {
    if (form.mode === "fixed") {
      const unit = cents(form.fixed.unit);
      if (unit !== null && unit > cap && free("hb-fixed-unit"))
        add("hb-fixed-unit", shareCapWords(cap, null));
    } else if (form.mode === "custom") {
      const over = customLines(form).findIndex(
        (line) => (cents(line) ?? 0) > cap,
      );
      if (over >= 0 && free("hb-custom-lines"))
        add(
          "hb-custom-lines",
          `第 ${over + 1} 行：${shareCapWords(cap, null)}`,
        );
    } else if (form.mode === "random" || form.mode === "timed_draw") {
      const field = form.mode === "random" ? "hb-random-total" : "hb-draw-pool";
      if (
        total !== null &&
        shares !== null &&
        total > cap * shares &&
        free(field)
      )
        add(field, shareCapWords(cap, cap * shares));
    }
  }
  return issues;
}

/** How long it stays open, in ms from the moment it opens. */
export function durationMs(form: FormState, now = Date.now()) {
  if (form.timing.kind === "at")
    return new Date(form.timing.at).getTime() - now;
  return Number(form.timing.value) * unitMs[form.timing.unit];
}

/** "24 小时后截止" / "10月16日 20:00 截止" for the summary. */
export function timingLine(form: FormState) {
  const draw = form.mode === "timed_draw";
  if (form.timing.kind === "at") {
    const at = new Date(form.timing.at);
    if (Number.isNaN(at.getTime()))
      return draw ? "开奖时间未定" : "截止时间未定";
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${at.getMonth() + 1}月${at.getDate()}日 ${pad(at.getHours())}:${pad(at.getMinutes())} ${draw ? "最晚开奖" : "截止"}`;
  }
  const value = form.timing.value.trim() || "?";
  return `开放后 ${value} ${unitLabels[form.timing.unit]}${draw ? "内开奖" : "截止"}`;
}

// ── Production ────────────────────────────────────────────────────────

const unitSeconds: Record<TimeUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3_600,
  days: 86_400,
};

/** A length of time in the largest whole unit (a timed draw's countdown). */
function timingOfSeconds(seconds: number, base: FormState["timing"]) {
  const { value, unit } = durationOfSeconds(seconds);
  return { ...base, kind: "duration" as const, value: String(value), unit };
}

const algorithmOf = (value: "double_mean_v1" | "bounded_mean_v1"): Algorithm =>
  value === "bounded_mean_v1" ? "bounded_mean" : "double_mean";

const participationOf = (
  mode: ActivityInput["participationMode"],
): FormState["participation"] => (mode === "direct" ? "direct" : "password");

/** A saved 红包 back into the form (📝 编辑). */
/** Another's 判定器 as a saved draft has it (§15.4), else null. */
function borrowedOf(activity: ManagedActivity): BorrowedJudge | null {
  const version = activity.config.judge?.version;
  const source = activity.judgeSource;
  if (version === undefined || !source) return null;
  const { declarations, network, ...rest } = source;
  return {
    n: version,
    source: rest,
    declarations,
    network,
    networkAck: activity.config.judge?.networkAck ?? null,
  };
}

export function formOf(activity: ManagedActivity, now = Date.now()): FormState {
  const base = emptyForm(now);
  const config = activity.config;
  const money = config.money;
  const deadline = config.deadline;
  const timing: FormState["timing"] =
    deadline.mode === "at"
      ? { ...base.timing, kind: "at", at: localInput(Date.parse(deadline.at)) }
      : "value" in deadline
        ? {
            ...base.timing,
            kind: "duration",
            value: String(deadline.value),
            unit: deadline.unit,
          }
        : money.mode === "timed_draw" && money.countdownSeconds
          ? timingOfSeconds(money.countdownSeconds, base.timing)
          : money.mode === "timed_draw"
            ? drawTiming(base)
            : base.timing;
  const unit =
    money.mode === "fixed"
      ? inputAmount(amountToMinor(money.totalAmount) / money.count)
      : "";
  const built: FormState = {
    ...base,
    funding: config.funding ?? "merchant",
    pointsSystemId: config.pointsSystemId ?? "",
    mode: money.mode,
    fixed:
      money.mode === "fixed"
        ? { unit, count: String(money.count) }
        : base.fixed,
    random:
      money.mode === "random"
        ? {
            total: money.totalAmount,
            count: String(money.count),
            algorithm: algorithmOf(money.algorithm),
          }
        : base.random,
    custom:
      money.mode === "custom"
        ? {
            lines: money.amounts.join("\n"),
            order: config.allocation,
          }
        : base.custom,
    draw:
      money.mode === "timed_draw"
        ? {
            pool: money.totalAmount,
            winners: String(money.count),
            limit: money.participantLimit ? String(money.participantLimit) : "",
            algorithm: algorithmOf(money.algorithm),
            fillPool: money.distributeFullPool,
          }
        : base.draw,
    judge:
      money.mode === "code"
        ? {
            total: money.totalAmount,
            sharesBefore:
              money.count !== undefined || money.minEach !== undefined,
            prompt: config.judge?.prompt ?? "",
            code: config.judge?.code ?? "",
            tests: config.judge?.tests ?? "",
            versions: config.judge?.versions ?? noVersions(),
            judgeId: config.judge?.judgeId ?? null,
            name: config.judge?.name ?? "",
            description: config.judge?.description ?? "",
            params: config.judge?.params ?? {},
            keysFilled: activity.judgeKeys ?? [],
            keys: {},
            borrowed: borrowedOf(activity),
          }
        : base.judge,
    participation: participationOf(
      activity.participationMode ?? config.participationMode,
    ),
    passwords: config.passwords.length > 0 ? [...config.passwords] : [""],
    pageOnly: config.forceDedicated,
    timing,
    beforeInfo: config.beforeInfo,
    afterClaimInfo: config.afterClaimInfo,
    afterEndInfo: config.afterEndInfo,
    topic: config.topicUrl,
    page: config.pageUrl ?? "",
    pageAutoOpen: config.pageAutoOpen === true,
    listed: config.joinSquare,
    allowTokens: config.allowTokens !== false,
    allowRaise: config.allowRaise === true,
    convertToBalance: config.convertToBalance === true,
    largeShares: config.largeShares === true,
    quantity: config.quantityVisibility === "fuzzy" ? "fuzzy" : "exact",
    humanCheck: config.humanCheck === true,
    // One turned on before there was a choice is Turnstile.
    humanCheckMethod:
      config.humanCheck === true
        ? (config.humanCheckMethod ?? "turnstile")
        : "cap",
    scope: config.scope
      ? {
          limited: true,
          levels: config.scope.levels ?? [],
          users: (config.scope.users ?? []).map((user) => ({
            username: user.username,
            known: user.linuxDoId !== null,
          })),
        }
      : base.scope,
    blocked: blockedFormOf(config.blocked),
  };
  // The default filled in at saving (withDefaultTitle) comes back as the
  // default, so it follows 份数 and 玩法 again rather than standing as if
  // typed; a title saved under an older default stays as it is (07 §5;
  // sweep 2026-11-21). defaultTitle does not read the title.
  return {
    ...built,
    title: config.title === defaultTitle(built) ? "" : config.title,
  };
}

/**
 * 再发一个同样的 (docs/play-again-design.md §2.2): a sent 红包 as a new
 * one's starting point. Not its 口令 (spent) nor a fixed time (passed);
 * of its 判定器's params only those everyone saw from opening (`shown`),
 * less their times (passed too): the ones 结束后公开 were told at the end. A
 * 判定器 it was sent with is
 * picked afresh (/new?judge=), the version that passes now, so only what
 * is around it is kept here; code from before 判定器 is deployed again.
 */
export function copyFormOf(
  activity: ManagedActivity,
  shown: readonly JudgeParam[],
  now = Date.now(),
): FormState {
  const base = emptyForm(now);
  const form = formOf(activity, now);
  const params = Object.fromEntries(
    shown
      .filter((item) => Object.hasOwn(form.judge.params, item.key))
      .map((item) => [
        item.key,
        withoutTimes(item, form.judge.params[item.key]),
      ]),
  );
  return {
    ...form,
    passwords: [""],
    timing: form.timing.kind === "at" ? base.timing : form.timing,
    judge:
      form.mode !== "code"
        ? base.judge
        : form.judge.judgeId
          ? {
              ...base.judge,
              total: form.judge.total,
              sharesBefore: form.judge.sharesBefore,
              prompt: form.judge.prompt,
              params,
            }
          : {
              ...base.judge,
              total: form.judge.total,
              sharesBefore: form.judge.sharesBefore,
              prompt: form.judge.prompt,
              code: form.judge.code,
              tests: form.judge.tests,
              params,
            },
  };
}

/** A param's value with its times to fill in anew (judge-wake-design §7). */
function withoutTimes(item: JudgeParam, value: unknown) {
  if (item.type === "time") return null;
  const time =
    item.type === "table" &&
    item.columns.find((column) => column.type === "time");
  return time && Array.isArray(value)
    ? value.map((row) => ({ ...row, [time.key]: null }))
    : value;
}

/** The 判定器 a sent 红包 was sent with, to pick again for its copy. */
export function copiedJudgeOf(activity: ManagedActivity) {
  return activity.config.money.mode === "code"
    ? (activity.config.judge?.judgeId ?? null)
    : null;
}

/**
 * 也发一个同样玩法的红包 (play-again-design §2.1): a new 红包 on that 玩法
 * and 怎么领, nothing else filled. A game's own 设置页 also brings what is
 * the game's to say (docs/attached-page-design.md §2.1): its page, opened as
 * the 红包 page is entered, the title, the notes and the 口令 it gives.
 * How much and how many shares stay the sender's to fill in.
 */
export function presetFormOf(
  mode: RewardMode,
  participation: "password" | "direct",
  {
    page,
    title,
    password,
    ...notes
  }: Partial<
    Pick<
      FormState,
      "page" | "title" | "beforeInfo" | "afterClaimInfo" | "afterEndInfo"
    >
  > & { password?: string } = {},
  now = Date.now(),
): FormState {
  return {
    ...withMode(emptyForm(now), mode),
    participation,
    ...(page ? { page, pageAutoOpen: true } : {}),
    ...(title ? { title } : {}),
    ...notes,
    ...(password && participation === "password"
      ? { passwords: [password] }
      : {}),
  };
}

/**
 * The form as production saves it, paid by `merchantId` (none for a
 * 🐟额红包). Checked first. `saved`: the 黑名单 of the draft it is open on.
 */
export function inputOf(
  form: FormState,
  merchantId: string,
  saved?: SavedBlocked,
): ActivityInput {
  const blocked = blockedInputOf(form, saved);
  const { total, shares, unit } = plan(form);
  const pool = formatAmount(total ?? 0);
  const count = shares ?? 1;
  const algorithm = (value: Algorithm) =>
    value === "bounded_mean" ? "bounded_mean_v1" : "double_mean_v1";
  const draw = form.mode === "timed_draw";
  // A timed draw counts down to its latest draw time; the others close.
  const countdown =
    draw && form.timing.kind === "duration"
      ? Number(form.timing.value) * unitSeconds[form.timing.unit]
      : undefined;
  const money: LdcMoney =
    form.mode === "fixed"
      ? { mode: "fixed", totalAmount: formatAmount((unit ?? 0) * count), count }
      : form.mode === "random"
        ? {
            mode: "random",
            algorithm: algorithm(form.random.algorithm),
            totalAmount: pool,
            count,
          }
        : form.mode === "custom"
          ? {
              mode: "custom",
              amounts: customLines(form).map((line) =>
                formatAmount(cents(line) ?? 0),
              ),
            }
          : form.mode === "code"
            ? { mode: "code", totalAmount: pool }
            : {
                mode: "timed_draw",
                algorithm: algorithm(form.draw.algorithm),
                totalAmount: pool,
                count,
                participantLimit: positiveInteger(form.draw.limit),
                distributeFullPool: form.draw.fillPool,
                ...(countdown ? { countdownSeconds: countdown } : {}),
              };
  const deadline: ActivityInput["deadline"] =
    form.timing.kind === "at"
      ? { mode: "at", at: new Date(form.timing.at).toISOString() }
      : draw
        ? { mode: "duration" }
        : form.timing.unit === "seconds"
          ? // Never offered for a deadline; were it there, a whole minute.
            {
              mode: "duration",
              value: Math.ceil(Number(form.timing.value) / 60),
              unit: "minutes",
            }
          : {
              mode: "duration",
              value: Number(form.timing.value),
              unit: form.timing.unit,
            };
  const coded = form.mode === "code";
  const password = !coded && form.participation === "password";
  // 代码判定红包只能在红包页领，自动加入红包广场 (07 §5).
  const pageOnly = coded || (password && form.pageOnly);
  return {
    title: form.title.trim(),
    topicUrl: normalizeTopic(form.topic).value,
    forceDedicated: pageOnly,
    joinSquare: form.listed || pageOnly,
    allowTokens: form.allowTokens,
    // Left out when off, as older saved forms are (idempotency).
    ...(form.allowRaise ? { allowRaise: true } : {}),
    // Said either way: left out, a save keeps the one there.
    convertToBalance: form.convertToBalance,
    deadline,
    allocation:
      form.mode === "random" || draw
        ? "random"
        : form.mode === "custom"
          ? form.custom.order
          : "sequential",
    passwords: password
      ? form.passwords.map((item) => item.trim()).filter(Boolean)
      : [],
    quantityVisibility: form.quantity,
    beforeInfo: form.beforeInfo,
    afterClaimInfo: form.afterClaimInfo,
    afterEndInfo: form.afterEndInfo,
    participationMode: coded ? "code" : form.participation,
    // Left out when off, so older saved forms keep their shape (idempotency).
    ...(form.humanCheck
      ? { humanCheck: true, humanCheckMethod: form.humanCheckMethod }
      : {}),
    ...(normalizePageUrl(form.page)
      ? {
          pageUrl: normalizePageUrl(form.page) ?? "",
          ...(form.pageAutoOpen ? { pageAutoOpen: true } : {}),
        }
      : {}),
    ...(scopeInputOf(form) ? { scope: scopeInputOf(form) } : {}),
    ...(blocked ? { blocked } : {}),
    // 每人上限 raised: 商户直发 only, left out when off (idempotency).
    ...(form.largeShares && form.funding === "merchant"
      ? { largeShares: true }
      : {}),
    rewardType: "ldc",
    // Left out for 商户直发, as before 🐟额红包 (idempotency).
    ...(form.funding === "balance"
      ? { funding: "balance" as const, merchantId: "" }
      : form.funding === "points"
        ? {
            funding: "points" as const,
            merchantId: "",
            pointsSystemId: form.pointsSystemId,
          }
        : { merchantId }),
    money,
    ...(coded
      ? {
          // Its versions are its 判定器's: never sent. Another's is its
          // version: its code and tests are the server's to put in.
          judge: {
            prompt: form.judge.prompt.trim(),
            code: form.judge.code,
            tests: form.judge.borrowed ? "" : form.judge.tests,
            ...(form.judge.judgeId && form.judge.borrowed
              ? {
                  judgeId: form.judge.judgeId,
                  version: form.judge.borrowed.n,
                  ...(form.judge.borrowed.networkAck
                    ? { networkAck: form.judge.borrowed.networkAck }
                    : {}),
                }
              : form.judge.judgeId
                ? {
                    judgeId: form.judge.judgeId,
                    name: form.judge.name.trim(),
                    description: form.judge.description.trim(),
                  }
                : {}),
            ...(Object.keys(form.judge.params).length > 0
              ? { params: form.judge.params }
              : {}),
            ...keysTyped(form),
          },
        }
      : {}),
  };
}

/**
 * After a save that stays on the page (📝): the 密钥 it sent are kept now
 * (已填写) and no longer typed — unless typed anew meanwhile.
 */
export function withKeysKept(form: FormState, sent: FormState = form) {
  const kept = Object.entries(sent.judge.keys)
    .filter(([, value]) => value.trim() !== "")
    .map(([key]) => key);
  if (kept.length === 0) return form;
  return {
    ...form,
    judge: {
      ...form.judge,
      keysFilled: [...new Set([...form.judge.keysFilled, ...kept])],
      keys: Object.fromEntries(
        Object.entries(form.judge.keys).filter(
          ([key, value]) =>
            !(kept.includes(key) && value === sent.judge.keys[key]),
        ),
      ),
    },
  };
}

/**
 * After the same save: those on 黑名单 sent by name alone take the ID the
 * answer noted them by, so the next save still means them, renamed since or
 * not (docs/claim-blocklist-design.md §6).
 */
export function withBlockedNoted(
  form: FormState,
  saved: ClaimBlocked = [],
): FormState {
  const noted = (person: ScopePerson) =>
    person.linuxDoId
      ? undefined
      : saved.find((user) => user.linuxDoId && sameNamedPerson(user, person));
  if (!form.blocked.some(noted)) return form;
  const seen = new Set(form.blocked.map((person) => person.linuxDoId));
  return {
    ...form,
    blocked: form.blocked.flatMap((person) => {
      const user = noted(person);
      if (!user) return [person];
      // Already on it by ID, under an earlier name.
      if (seen.has(user.linuxDoId)) return [];
      seen.add(user.linuxDoId);
      return [{ ...person, ...user, known: true }];
    }),
  };
}

/** 密钥 typed (judge-key §3): sent once, those left blank keep theirs. */
function keysTyped(form: FormState) {
  const typed = Object.entries(form.judge.keys)
    .map(([key, value]) => [key, value.trim()] as const)
    .filter(([, value]) => value !== "");
  return typed.length > 0 ? { keys: Object.fromEntries(typed) } : {};
}

/**
 * An opened 红包's input with this form's edits: after opening only its
 * words, the post link, 加入广场, how quantities show and 领取前人机验证
 * may change, and its 附带网页 once it is over (attached-page §1) unless
 * the 站长 stopped it; until it is over its 黑名单 may change too, and a
 * 口令红包 takes more 口令 after its own. Everything else is sent back as
 * it was saved. `before`: its 黑名单 as the form started from.
 */
export function openedInputOf(
  activity: ManagedActivity,
  form: FormState,
  before: ScopePerson[],
): ActivityInput {
  const over = activity.status === "ended" || activity.status === "archived";
  const page = normalizePageUrl(form.page);
  const kept = activity.config.passwords;
  return {
    ...activity.config,
    ...(activity.participationMode === "password" && !over
      ? {
          passwords: [
            ...kept,
            ...form.passwords
              .slice(kept.length)
              .map((item) => item.trim())
              .filter(Boolean),
          ],
        }
      : {}),
    ...(over
      ? {}
      : {
          blocked: blockedInputOf(form, {
            before,
            now: activity.config.blocked,
          }),
        }),
    ...(over && !activity.pageStopped
      ? {
          pageUrl: page ?? "",
          pageAutoOpen: page !== null && form.pageAutoOpen,
        }
      : {}),
    title: form.title.trim(),
    topicUrl: normalizeTopic(form.topic).value,
    joinSquare: form.listed,
    allowTokens: form.allowTokens,
    allowRaise: form.allowRaise || undefined,
    // Only ever turned on here; left out, the one there stays.
    convertToBalance: form.convertToBalance || undefined,
    quantityVisibility: form.quantity,
    beforeInfo: form.beforeInfo,
    afterClaimInfo: form.afterClaimInfo,
    afterEndInfo: form.afterEndInfo,
    humanCheck: form.humanCheck,
    ...(form.humanCheck ? { humanCheckMethod: form.humanCheckMethod } : {}),
    // Its 密钥 may still change (judge-key §3).
    ...(activity.config.judge && "keys" in keysTyped(form)
      ? { judge: { ...activity.config.judge, ...keysTyped(form) } }
      : {}),
  };
}

/** Whether a saved 红包 holds what was sent (a 409 after a lost answer). */
export function sameInput(saved: ActivityInput, sent: ActivityInput) {
  const { money: savedMoney, ...savedRest } = saved;
  const { money: sentMoney, ...sentRest } = sent;
  const comparable = (input: Omit<ActivityInput, "money">) =>
    JSON.stringify({
      title: input.title.trim(),
      topicUrl: input.topicUrl,
      forceDedicated: input.forceDedicated,
      joinSquare: input.joinSquare,
      deadline: input.deadline,
      allocation: input.allocation,
      passwords: input.passwords,
      quantityVisibility: input.quantityVisibility,
      beforeInfo: input.beforeInfo,
      afterClaimInfo: input.afterClaimInfo,
      afterEndInfo: input.afterEndInfo,
      merchantId: input.merchantId,
      funding: input.funding ?? "merchant",
      pointsSystemId: input.pointsSystemId ?? "",
      humanCheck: input.humanCheck === true,
      humanCheckMethod:
        input.humanCheck === true
          ? (input.humanCheckMethod ?? "turnstile")
          : null,
      pageUrl: input.pageUrl ?? "",
      pageAutoOpen: input.pageUrl ? input.pageAutoOpen === true : false,
      // 允许用令牌领: a refused save that changed only this must not read
      // as saved (sweep 2026-11-21).
      allowTokens: input.allowTokens !== false,
      allowRaise: input.allowRaise === true,
      largeShares: input.largeShares === true,
      // What a save sends of its code (its versions come back with it).
      judge: input.judge
        ? {
            prompt: input.judge.prompt.trim(),
            code: input.judge.code,
            tests: input.judge.tests,
            judgeId: input.judge.judgeId ?? null,
            version: input.judge.version ?? null,
            networkAck: input.judge.networkAck ?? null,
            params: input.judge.params ?? null,
          }
        : null,
      scope: input.scope
        ? {
            levels: input.scope.levels ?? null,
            users: (input.scope.users ?? [])
              .map((user) => user.username.toLowerCase())
              .sort(),
          }
        : null,
    });
  // 每人上限 as saved comes of funding and largeShares, compared above.
  return (
    comparable(savedRest) === comparable(sentRest) &&
    // 改发到🐟额 left out kept what was there.
    (sentRest.convertToBalance === undefined ||
      (savedRest.convertToBalance === true) === sentRest.convertToBalance) &&
    sameBlocked(savedRest.blocked, sentRest.blocked) &&
    sameLdcMoney(withoutMaxEach(savedMoney), withoutMaxEach(sentMoney))
  );
}

function withoutMaxEach(money: ActivityInput["money"]): ActivityInput["money"] {
  if (!("maxEach" in money)) return money;
  const { maxEach: _saved, ...rest } = money;
  return rest;
}

/**
 * 每人上限 (docs/payout-cap-design.md §1): the most one person can get, in
 * 分; null where nothing caps it (🐟额, 三方积分).
 */
export function formShareCap(form: FormState) {
  return form.funding === "merchant" ? payoutShareCap(form.largeShares) : null;
}

/**
 * Whether, with no cap, one person could get more than 800 LDC from these
 * amounts: 「单份可以超过 800 LDC」 is offered then (and while it is on).
 */
export function wantsLargeShares(form: FormState) {
  if (form.funding !== "merchant") return false;
  const safe = PAYOUT_SAFE_SHARE_MINOR;
  const { total, shares, unit } = plan(form);
  switch (form.mode) {
    case "fixed":
      return unit !== null && unit > safe;
    case "custom":
      return customLines(form).some((line) => (cents(line) ?? 0) > safe);
    case "code":
      return total !== null && total > safe;
    case "random":
    case "timed_draw": {
      if (total === null || shares === null) return false;
      // Fewer winners than shares take the whole pool (人数不足时发完奖池).
      if (shares === 1 || (form.mode === "timed_draw" && form.draw.fillPool))
        return total > safe;
      const algorithm =
        form.mode === "random" ? form.random.algorithm : form.draw.algorithm;
      const most =
        algorithm === "bounded_mean"
          ? Math.ceil((3 * total) / (2 * shares))
          : Math.floor((2 * total) / shares);
      return most > safe;
    }
  }
}

/** 每人上限 in words, for amounts over it (the form's own, with the switch). */
function shareCapWords(cap: number, maxTotal: number | null) {
  const whole = formatWholeAmount;
  const total =
    maxTotal === null ? "" : `，这样分总额最多 ${whole(maxTotal)} LDC`;
  return cap > PAYOUT_SAFE_SHARE_MINOR
    ? `每份最多 ${whole(cap)} LDC${total}。Credit 站每天最多只能发出这么多。`
    : `每份最多 ${whole(cap)} LDC${total}。要发更多，打开下面的“单份可以超过 800 LDC”。`;
}

/**
 * A picked 判定器's `hongbao` (docs/judge-square-design.md §4): its
 * defaults on whatever is still as a new form has it — the amounts left
 * empty, 24 hours to the deadline, no prompt — and 领取前人机验证 and
 * 打开红包页时自动打开 (attached-page §2.7) on when it suggests them.
 */
export function withJudgeDefaults(
  form: FormState,
  rules: JudgeHongbaoRules | null | undefined,
): FormState {
  if (!rules) return form;
  const blank = (value: string) => value.trim() === "";
  const judge = { ...form.judge };
  if (rules.total?.default !== undefined && blank(judge.total))
    judge.total = inputAmount(rules.total.default);
  if (rules.prompt !== undefined && blank(judge.prompt))
    judge.prompt = rules.prompt;
  const untouched =
    form.timing.kind === "duration" &&
    form.timing.value === "24" &&
    form.timing.unit === "hours";
  return {
    ...form,
    judge,
    ...(rules.deadline && untouched
      ? {
          timing: {
            ...form.timing,
            value: String(rules.deadline.value),
            unit: rules.deadline.unit,
          },
        }
      : {}),
    ...(rules.humanCheck ? { humanCheck: true } : {}),
    ...(rules.pageAutoOpen ? { pageAutoOpen: true } : {}),
  };
}
