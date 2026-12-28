import type {
  ActivityEndReason,
  ActivityInput,
  ActivityParticipationResponse,
  ActivityPasswords,
  ActivityPoints,
  ActivityRaise,
  AmountUnit,
  AttachedPage,
  AuthorClaim,
  ClaimDetail,
  DrawProof,
  HumanCheckMethod,
  LdcOpeningBlockedReason,
  ManagedActivity,
  PaymentView,
  PublicActivity,
  PublicClaimScope,
  PublicJudge,
  PublicRecipientList,
  ViewerStats,
} from "@hb/contracts";
import { rewardSummaryOf, type Split, splitOf } from "./hongbao-text";
import type { RosterTitle } from "./titles";
import { unitOf } from "./units";

// What a 红包 page shows, by the tiers the API serves (05 §数据分级): the
// public activity, the roster (always public), what opens at the end, and
// the viewer's own claim or sign-up. Pure mappers from production data to
// the shapes the 红包 components draw.

export type RewardMode = "fixed" | "random" | "custom" | "timed_draw" | "code";

/** The 红包 itself, as its components need it. */
export type HongbaoActivity = {
  id: string;
  title: string;
  author: { displayName: string; username: string; avatarUrl: string | null };
  mode: RewardMode;
  /** 代码判定: its code judges what is typed (no 口令). */
  participation: "password" | "direct" | "code";
  /** Saved but not opened (草稿): 未开放 to whoever has its link. */
  draft: boolean;
  /** 定时开放 (docs/scheduled-opening-design.md): when it opens by itself. */
  scheduledOpenAt?: number;
  /** Its last timing did not open it (its sender's read only). */
  scheduleFailure?: { at: number; reason: string };
  /** The sender's read's version, for what they change from its page. */
  version?: number;
  /** Why it could not open now (the sender's read of a draft). */
  openingBlocked?: LdcOpeningBlockedReason;
  topic?: { topicId: string; postNumber: number };
  totalAmount: string;
  unitAmount?: string;
  /** Shares offered; for a timed draw, the number of winners. */
  shares: number;
  /** 拼手气's and a timed draw's 分法. */
  split?: Split;
  /** The rule in one line, for lists ("固定均分 · 0.50 LDC / 份"). */
  rewardSummary: string;
  /** 说明 (Markdown). */
  beforeInfo: string;
  /** 首页领取 off: its 口令 match only on its own page (07 §6). */
  pageOnly: boolean;
  /** 领取前人机验证: claiming or signing up first passes a human check. */
  humanCheck: boolean;
  /** Which, with humanCheck (one from before the choice is Turnstile). */
  humanCheckMethod?: HumanCheckMethod;
  /** 领取范围: who may (docs/claim-scope-design.md); absent for everyone. */
  scope?: PublicClaimScope;
  /** A 🐟额红包: what is taken goes into 🐟额 (balance-design §14). */
  fish: boolean;
  /**
   * 三方积分红包 (docs/third-party-points-design.md): its system as the
   * 红包 keeps it, and why it stopped by itself.
   */
  points?: ActivityPoints;
  /** What its amounts are in: LDC, or its 三方积分's unit and 最小单位. */
  unit: AmountUnit;
  /** 限时开奖: who signed up so far; null when that is not public. */
  registered?: number | null;
  /** 商户直发: whose Credit account pays it (the sender's read only). */
  merchantId?: string;
  /** 自定义金额's order, known to the sender only. */
  custom?: { allocation: "sequential" | "random" };
  /**
   * A 草稿's deadline as set (a timed draw's latest draw time): counted
   * from opening, or a fixed time.
   */
  draftTiming?:
    | { kind: "duration"; value: number; unit: DurationUnit }
    | { kind: "at"; at: string };
  /** Every 口令: the sender's own view only. */
  passwords: string[];
  /**
   * 代码判定 (docs/programmable-hongbao-design.md §6): the prompt, the
   * fingerprints, whether failing code paused it, and once over the code.
   */
  judge?: PublicJudge;
  /** 代码判定's 每份至少. */
  minEach?: string;
  /** 代码判定: the code in full, for its sender while it runs (07 §6). */
  senderCode?: string;
  /** 附带网页 (docs/attached-page-design.md): absent when none or not shown. */
  page?: AttachedPage;
  /**
   * Its merchant's Credit balance ran short: claims wait until its
   * payments go through, or it ends at this time (docs/payout-stop-design.md §6);
   * null once that is over and it still waits.
   */
  fundsPaused?: { stopAt: number | null };
  /** Ended for that: three days short (payout-stop §1). */
  fundsStopped?: true;
  /** When it opened (a draft has not). */
  openedAt?: number;
  /** 在看人数 once it is over (docs/viewer-stats-design.md). */
  viewers?: ViewerStats;
  /**
   * 加注 (docs/raise-design.md): whether it takes one now, and what was
   * added; a 模糊 红包's amount for its sender only.
   */
  raise?: ActivityRaise;
  /** A 模糊 红包's numbers, from its sender's own read. */
  own?: {
    totalAmount: string;
    total: number;
    claimed: number;
    /** 限时开奖: who signed up, and 报名上限. */
    registered: number | null;
    limit: number | null;
  };
  /** 限时开奖: 人数不足时发完奖池. */
  fillPool?: boolean;
};

export type DurationUnit = "seconds" | "minutes" | "hours" | "days";

const unitSeconds: Record<DurationUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3_600,
  days: 86_400,
};

/** Seconds (a timed draw's countdown) in the largest unit they fill. */
export function durationOfSeconds(seconds: number): {
  value: number;
  unit: DurationUnit;
} {
  const unit = (["days", "hours", "minutes"] as const).find(
    (each) => seconds % unitSeconds[each] === 0,
  );
  return unit
    ? { value: seconds / unitSeconds[unit], unit }
    : { value: seconds, unit: "seconds" };
}

/** 已领完 · 已过期 · 已开奖 · 无人报名 · 开奖中 · 已提前结束 */
export type EndReason =
  | "sold_out"
  | "expired"
  | "drawn"
  | "empty"
  | "settling"
  | "closed"
  /** 代码判定红包 stopped by the 站长 (07 §10). */
  | "stopped"
  /** 代码判定红包 its code ended (docs/judge-page-design.md §11.3). */
  | "judge"
  /** 代码判定, protocol 5: ended, everyone being settled (multi-prize §2). */
  | "settle"
  /** Its merchant stayed short of funds three days (payout-stop §1). */
  | "funds";

export const endLabels: Record<EndReason, string> = {
  sold_out: "已领完",
  expired: "已过期",
  drawn: "已开奖",
  empty: "无人报名",
  settling: "开奖中",
  closed: "已提前结束",
  stopped: "已停用",
  judge: "判定器结束",
  settle: "结算中",
  funds: "已提前结束",
};

export type FuzzyLevel = "plenty" | "limited" | "low" | "empty";
/** Production's levels, without its "奖励" prefix. */
export const fuzzyLabels: Record<FuzzyLevel, string> = {
  plenty: "充足",
  limited: "有限",
  low: "少量",
  empty: "已领完",
};

export type DrawState = "waiting" | "settling" | "completed" | "empty";

export type PublicView = {
  ended: boolean;
  endReason: EndReason | null;
  openedAt: number;
  deadlineAt: number;
  /** Fuzzy shows only a level: no share count, no fixed-split total. */
  quantity:
    | { kind: "exact"; taken: number; total: number }
    | { kind: "fuzzy"; level: FuzzyLevel }
    /**
     * 代码判定, protocol 5: no shares, 奖池还剩 (multi-prize §4.1), and
     * how much of the whole that is ("30%").
     */
    | { kind: "pool"; left: string; share: string };
  draw: {
    state: DrawState;
    /** Sign-ups, winners and 报名上限 are hidden when quantity is fuzzy. */
    registered: number | null;
    winners: number | null;
    limit: number | null;
    /** 报名上限 reached: settling early rather than at the deadline. */
    full: boolean;
  } | null;
  /** 开奖证明 (v2): a draw's drand round, or a queue's 封存值. */
  drawProof: DrawProof | null;
  /** 结束说明: public once the 红包 has ended. */
  afterEndInfo?: string;
  /**
   * The 名单入口's faces, from the same read as the numbers above them
   * (only a single 红包's read has them).
   */
  rosterPreview: { id: string; name: string; avatarUrl: string | null }[];
};

const topicPattern = /^https:\/\/linux\.do\/t\/(?:topic\/)?(\d+)\/(\d+)$/u;

function topicOf(url: string | null) {
  const match = url ? topicPattern.exec(url) : null;
  return match?.[1] && match[2]
    ? { topicId: match[1], postNumber: Number(match[2]) }
    : undefined;
}

/** A draft's deadline as set: a fixed time, or counted from opening. */
function timingOf(
  deadline: ActivityInput["deadline"] | undefined,
  countdown: number | undefined,
): HongbaoActivity["draftTiming"] {
  if (!deadline) return undefined;
  if (deadline.mode === "at") return { kind: "at", at: deadline.at };
  if ("value" in deadline)
    return { kind: "duration", value: deadline.value, unit: deadline.unit };
  return countdown
    ? { kind: "duration", ...durationOfSeconds(countdown) }
    : undefined;
}

/** The 红包 as its components draw it; the sender's own read adds its setup. */
export function hongbaoOf(
  activity: PublicActivity,
  managed?: ManagedActivity | null,
): HongbaoActivity {
  const reward = activity.reward;
  const config = managed?.config;
  const countdown =
    config?.money.mode === "timed_draw"
      ? config.money.countdownSeconds
      : activity.draftCountdownSeconds;
  return {
    id: activity.id,
    title: activity.title,
    author: {
      displayName:
        activity.author.displayName || activity.author.username || "红包作者",
      username: activity.author.username,
      avatarUrl: activity.author.avatarUrl,
    },
    mode: reward?.mode ?? "fixed",
    participation: activity.participationMode ?? "password",
    draft: activity.status === "draft",
    ...(activity.scheduledOpenAt
      ? { scheduledOpenAt: Date.parse(activity.scheduledOpenAt) }
      : {}),
    ...(managed ? { version: managed.version } : {}),
    ...(managed?.openingBlockedReason
      ? { openingBlocked: managed.openingBlockedReason }
      : {}),
    ...(activity.fundsPaused
      ? {
          fundsPaused: {
            stopAt:
              activity.fundsPaused.stopAt === null
                ? null
                : Date.parse(activity.fundsPaused.stopAt),
          },
        }
      : {}),
    ...(activity.fundsStopped ? { fundsStopped: true as const } : {}),
    ...(activity.openedAt ? { openedAt: Date.parse(activity.openedAt) } : {}),
    ...(activity.viewers ? { viewers: activity.viewers } : {}),
    ...(managed?.scheduleFailure
      ? {
          scheduleFailure: {
            at: Date.parse(managed.scheduleFailure.at),
            reason: managed.scheduleFailure.reason,
          },
        }
      : {}),
    topic: topicOf(activity.topicUrl),
    totalAmount: reward?.totalAmount ?? "",
    unitAmount: reward?.unitAmount,
    shares:
      reward?.count ??
      (activity.quantity.mode === "exact" ? activity.quantity.total : 0),
    split: splitOf(reward?.algorithm),
    rewardSummary: rewardSummaryOf(reward, unitOf(activity)),
    beforeInfo: activity.beforeInfo,
    pageOnly: activity.forceDedicated,
    humanCheck: activity.humanCheck === true,
    ...(activity.humanCheck === true
      ? { humanCheckMethod: activity.humanCheckMethod ?? "turnstile" }
      : {}),
    ...(activity.scope ? { scope: activity.scope } : {}),
    fish: activity.funding === "balance",
    ...(activity.points ? { points: activity.points } : {}),
    unit: unitOf(activity),
    ...(activity.draw
      ? { registered: activity.draw.registeredCount ?? null }
      : {}),
    ...(config?.merchantId ? { merchantId: config.merchantId } : {}),
    custom:
      config && config.money.mode === "custom"
        ? { allocation: config.allocation }
        : undefined,
    // Anyone's read of a draft carries its deadline as set (05 §13).
    draftTiming:
      activity.status === "draft"
        ? timingOf(config?.deadline ?? activity.draftDeadline, countdown)
        : undefined,
    passwords: config?.passwords ?? [],
    ...(activity.judge ? { judge: activity.judge } : {}),
    ...(reward?.minEach ? { minEach: reward.minEach } : {}),
    ...(config?.judge ? { senderCode: config.judge.code } : {}),
    ...(activity.page ? { page: activity.page } : {}),
    ...(activity.raise
      ? {
          raise: {
            ...activity.raise,
            // Only what the public read leaves out: it is the newer one.
            ...(activity.raise.amount === undefined && managed?.raise
              ? { amount: managed.raise.amount }
              : {}),
          },
        }
      : {}),
    ...(managed && activity.quantity.mode === "fuzzy"
      ? {
          own: {
            totalAmount: managed.reward?.totalAmount ?? "",
            total: managed.totalCount,
            claimed: managed.claimedCount,
            registered: managed.draw?.registeredCount ?? null,
            limit: managed.draw?.participantLimit ?? null,
          },
        }
      : {}),
    ...(reward?.distributeFullPool ? { fillPool: true } : {}),
  };
}

function soldOut(activity: PublicActivity) {
  const { quantity } = activity;
  if (quantity.mode === "exact") return quantity.remaining <= 0;
  if (quantity.mode === "fuzzy") return quantity.level === "empty";
  if (quantity.mode === "availability") return !quantity.available;
  if (quantity.mode === "pool") return quantity.left === "0.00";
  return false;
}

/** The stored reason in the page's words (points: 三方积分 stopped paying). */
const storedReasons: Record<ActivityEndReason, EndReason> = {
  exhausted: "sold_out",
  expired: "expired",
  manual: "closed",
  judge: "judge",
  stopped: "stopped",
  funds: "funds",
  points: "closed",
};

/**
 * Why it ended, as stored when it did. The clock and what is left tell only
 * until then (at its deadline, before the sweep): one ended early passes its
 * deadline too, and a 🐟额 pool reads 0 once its rest went back.
 */
function endReasonOf(activity: PublicActivity, now: number): EndReason | null {
  if (activity.status === "draft") return null;
  if (activity.fundsStopped || activity.endReason === "funds") return "funds";
  // Its draw never ran: `empty` there is no 无人报名.
  if (activity.endReason === "points") return "closed";
  const draw = activity.draw;
  if (draw) {
    if (draw.state === "settling") return "settling";
    if (draw.state === "completed") return "drawn";
    if (draw.state === "empty") return "empty";
    return activity.status === "active" ? null : "drawn";
  }
  if (activity.judge?.settling) return "settle";
  if (activity.stopped || activity.judge?.stopped) return "stopped";
  if (activity.judge?.endedByCode) return "judge";
  if (activity.endReason) return storedReasons[activity.endReason];
  if (soldOut(activity)) return "sold_out";
  const deadline = activity.deadlineAt ? Date.parse(activity.deadlineAt) : null;
  if (deadline !== null && deadline <= now) return "expired";
  if (activity.status === "active") return null;
  return "closed";
}

/**
 * 封票 and not over (docs/judge-wake-design.md §5): its sender sees nobody
 * else's submissions. Its seed comes out as they do, by the server's clock;
 * its code may have been out all along (一直公开).
 */
export const sealedNow = ({ judge }: { judge?: PublicJudge }) =>
  judge?.sealed === true && judge.seed === undefined;

const fuzzyLevelOf = (activity: PublicActivity): FuzzyLevel => {
  const { quantity } = activity;
  if (quantity.mode === "fuzzy") return quantity.level;
  if (quantity.mode === "availability")
    return quantity.available ? "plenty" : "empty";
  return "plenty";
};

/**
 * What 奖池还剩 is of the whole pool: "30%", "不到 1%" while any is left,
 * "100%" only when none was taken.
 */
export function poolShare(left: string, total: string | undefined) {
  const whole = Number(total);
  const part = Number(left);
  if (!(whole > 0)) return "";
  if (part <= 0) return "0%";
  const percent = (part / whole) * 100;
  if (percent < 1) return "不到 1%";
  return `${part >= whole ? 100 : Math.min(99, Math.floor(percent))}%`;
}

/** The public tier: anyone may see this. */
export function publicViewOf(
  activity: PublicActivity,
  now = Date.now(),
): PublicView {
  const endReason = endReasonOf(activity, now);
  const draw = activity.draw;
  const deadline = draw?.deadlineAt ?? activity.deadlineAt;
  const limit = draw?.participantLimit ?? null;
  const registered = draw?.registeredCount ?? null;
  return {
    ended: endReason !== null,
    endReason,
    openedAt: activity.openedAt ? Date.parse(activity.openedAt) : now,
    deadlineAt: deadline ? Date.parse(deadline) : now,
    quantity:
      activity.quantity.mode === "exact"
        ? {
            kind: "exact",
            taken: activity.quantity.claimed,
            total: activity.quantity.total,
          }
        : activity.quantity.mode === "pool"
          ? {
              kind: "pool",
              left: activity.quantity.left,
              share: poolShare(
                activity.quantity.left,
                activity.reward?.totalAmount,
              ),
            }
          : { kind: "fuzzy", level: fuzzyLevelOf(activity) },
    draw: draw
      ? {
          state: draw.state,
          registered,
          winners: draw.winnerCount,
          limit,
          full:
            draw.reason === "full" ||
            (limit !== null && registered !== null && registered >= limit),
        }
      : null,
    drawProof: activity.drawProof ?? null,
    afterEndInfo: endReason ? activity.afterEndInfo : undefined,
    rosterPreview: (activity.rosterPreview ?? []).map((person) => ({
      id: person.id,
      name: person.displayName || person.username,
      avatarUrl: person.avatarUrl,
    })),
  };
}

/** Under a seal that can no longer be opened (page and forum image). */
export function endHint(view: PublicView) {
  if (view.endReason === "settling")
    return view.draw?.full ? "报名已满，正在开奖…" : "报名已截止，正在开奖…";
  return {
    sold_out: "红包已领完",
    expired: "红包已过期",
    drawn: "已开奖",
    empty: "无人报名",
    closed: "红包已提前结束",
    stopped: "红包已被站长停用",
    judge: "判定器结束了这个红包",
    settle: "红包已结束，正在给大家结算…",
    funds: "红包作者的商户余额不足，红包已结束",
  }[view.endReason ?? "expired"];
}

export type RosterRow = {
  id: string;
  /** Place in the list: claim order, or prize order for winners. */
  rank: number;
  name: string;
  username: string;
  avatarUrl: string | null;
  you: boolean;
  amount: string | null;
  at: number;
  titles: RosterTitle[];
  /** The sender's view: the 口令 used and the payment (06 §红包作者名单). */
  password?: string | null;
  payment?: PaymentView | null;
  /** 代码判定, the sender's view: what was typed, and the code's own number. */
  judge?: AuthorClaim["judge"];
  /** 代码判定: 第 N 次领到, for everyone (05 §7). */
  attempt?: number;
  /** Taken with a 个人令牌: a script or client (docs/personal-token-design.md §8). */
  token?: true;
};

/**
 * Always public. Claims (and sign-ups) in the order they happened, so a rank
 * never changes as more people join; a drawn timed draw adds its winners,
 * best prize first.
 */
export type Roster =
  | { kind: "claims"; rows: RosterRow[]; luck?: LuckTitles }
  | { kind: "registrations"; rows: RosterRow[] }
  | {
      kind: "draw";
      winners: RosterRow[];
      registrations: RosterRow[];
      luck?: LuckTitles;
    };

/** Whose shares are 手气王 and 手气亡, over the whole 名单. */
type LuckTitles = NonNullable<PublicRecipientList["titles"]>;

/**
 * The roster as the cover and the 名单弹窗 show it. Winners come from the
 * API best prize first, page after page: a rank is their place in it.
 */
export function rosterOf(
  view: PublicView,
  claims: RosterRow[],
  registrations: RosterRow[],
  luck?: LuckTitles,
): Roster {
  if (!view.draw) return { kind: "claims", rows: claims, luck };
  if (view.draw.state !== "completed")
    return { kind: "registrations", rows: registrations };
  return { kind: "draw", winners: claims, registrations, luck };
}

/** Why a 口令 is known to this viewer, in the order the labels win. */
export type PasswordLabel =
  | "registered"
  | "claimed"
  | "solved"
  | "public"
  | "own";

export type PasswordView = {
  /** added: put in after the 红包 opened (business-spec 开放后修改). */
  known: { text: string; label: PasswordLabel; added?: boolean }[];
  hidden: number;
  /** 验证其他口令: took part, 口令 红包, still running, something left. */
  canVerify: boolean;
};

const noPasswords: PasswordView = { known: [], hidden: 0, canVerify: false };

/**
 * The viewer's 口令 tier (the passwords endpoint), or every one for the
 * sender: theirs, the one they took their own share with marked as
 * anyone's would be (自领, docs/self-claim-design.md).
 */
export function passwordViewOf(
  passwords: ActivityPasswords | undefined,
  sender?: {
    passwords: string[];
    used?: { text: string; label: "claimed" | "registered" } | null;
    /** Those added after it opened. */
    added?: string[];
  } | null,
): PasswordView {
  if (sender)
    return {
      known: sender.passwords.map((text) => ({
        text,
        label: sender.used?.text === text ? sender.used.label : "own",
        added: sender.added?.includes(text),
      })),
      hidden: 0,
      canVerify: false,
    };
  if (!passwords) return noPasswords;
  return {
    known: passwords.passwords.map((item) => ({
      text: item.text,
      label: item.isRegistrationPassword
        ? "registered"
        : item.isClaimPassword
          ? "claimed"
          : item.isSolved
            ? "solved"
            : "public",
      added: item.addedAfterOpening,
    })),
    hidden: passwords.hiddenCount,
    canVerify: passwords.canSolve && passwords.hiddenCount > 0,
  };
}

export type Mine =
  | {
      kind: "claimed";
      /** The claim, to send its payment again (my-result.tsx). */
      claimId: string;
      amount: string;
      password: string | null;
      at: number;
      titles: RosterTitle[];
      afterClaimInfo?: string;
      payment: PaymentView | null;
      /** 自领: the sender's own share, unpaid (docs/self-claim-design.md). */
      self: boolean;
      /** 代码判定: what was typed, the code's reply, why the amount differs. */
      judge?: ClaimDetail["judge"];
    }
  | {
      kind: "registered";
      outcome: "waiting" | "settling" | "won" | "lost";
      /** A win's claim. */
      claimId: string | null;
      amount?: string;
      password: string | null;
      at: number;
      titles: RosterTitle[];
      afterClaimInfo?: string;
      payment: PaymentView | null;
      /** 自领: a prize the sender drew themselves, unpaid. */
      self: boolean;
    };

function claimed(claim: ClaimDetail, titles: RosterTitle[]): Mine {
  return {
    kind: "claimed",
    claimId: claim.id,
    amount: claim.amount,
    password: claim.sourcePassword ?? null,
    at: Date.parse(claim.claimedAt),
    titles,
    afterClaimInfo: claim.afterClaimInfo || undefined,
    payment: claim.payment ?? null,
    self: claim.self === true,
    ...(claim.judge ? { judge: claim.judge } : {}),
  };
}

/** 手气王 or 手气亡 of one share, wherever its row is in the 名单. */
export const luckOf = (
  luck: LuckTitles | undefined,
  claimId: string | undefined,
): RosterTitle[] =>
  claimId === undefined
    ? []
    : luck?.highestClaimIds.includes(claimId)
      ? ["highest"]
      : luck?.lowestClaimIds.includes(claimId)
        ? ["lowest"]
        : [];

/**
 * Whether the end may still change the viewer's 手气王 / 手气亡, so their page
 * reads the 名单 once more then: among the rows it has read, nobody else took
 * more, or nobody took less. Most are neither by then, and read nothing.
 */
export function mayTakeTitle(
  participation: Partial<ActivityParticipationResponse> | null | undefined,
  rows: RosterRow[],
) {
  const own = participation?.registration?.claim ?? participation?.claim;
  if (!own || own.self) return false;
  const mine = Number(own.amount);
  const others = rows.filter(
    (row) => !row.you && row.amount !== null && !row.titles.includes("self"),
  );
  return !(
    others.some((row) => Number(row.amount) > mine) &&
    others.some((row) => Number(row.amount) < mine)
  );
}

/**
 * The viewer's own claim or sign-up, with their titles: 手气王 and 手气亡 from
 * who has them in all of the 名单 (its own row may be pages down), the others
 * from that row (手速王 is always on the first page).
 */
export function mineOf(
  participation: Partial<ActivityParticipationResponse> | null | undefined,
  view: PublicView,
  roster: Roster,
): Mine | null {
  const rows = roster.kind === "draw" ? roster.winners : roster.rows;
  const share = participation?.registration?.claim ?? participation?.claim;
  const own =
    rows.find((row) => row.you)?.titles ?? (share?.self ? ["self"] : []);
  const luck = roster.kind === "registrations" ? undefined : roster.luck;
  const titles: RosterTitle[] =
    luck && !share?.self
      ? [
          ...luckOf(luck, share?.id),
          ...own.filter((title) => title !== "highest" && title !== "lowest"),
        ]
      : own;
  if (participation?.claim && !participation.registration)
    return claimed(participation.claim, titles);
  const registration = participation?.registration;
  if (!registration) return null;
  const outcome =
    registration.status === "won"
      ? "won"
      : registration.status === "not_won"
        ? "lost"
        : registration.status === "drawing" || view.draw?.state === "settling"
          ? "settling"
          : "waiting";
  const claim = registration.claim;
  return {
    kind: "registered",
    outcome,
    claimId: outcome === "won" ? (claim?.id ?? null) : null,
    amount: outcome === "won" ? claim?.amount : undefined,
    password: registration.sourcePassword ?? null,
    at: Date.parse(registration.registeredAt),
    titles: outcome === "won" ? titles : [],
    afterClaimInfo:
      outcome === "won" ? claim?.afterClaimInfo || undefined : undefined,
    payment: outcome === "won" ? (claim?.payment ?? null) : null,
    self: outcome === "won" && claim?.self === true,
  };
}
