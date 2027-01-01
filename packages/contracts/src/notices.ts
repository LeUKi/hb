import { z } from "zod";
import type { JudgeNoticesNeeded } from "./judge";
import { MINI_SQUARE_MAX, type MiniPool } from "./mini-notices";
import { PAYOUT_FUNDS_WAIT_DAYS } from "./payments";

// 私信通知 (docs/notification-design.md): mail to a user's 社区 隐私邮箱,
// which the 社区 turns into a private message from the 站长's account.
// Each kind below can be turned off on /notifications; 等的红包开放了,
// 红包广场有新红包 and 判定器的通知 have no switch here: each is asked for
// where it is, and goes by 微通知 alone, never by mail (§3.1).

export const NOTICE_CATEGORIES = [
  "draw_won",
  "payout_failed",
  "payout_stuck",
  "payout_key",
  "payout_stopped",
  "schedule_failed",
  "judge_paused",
  "hongbao_stopped",
  "points_hongbao_ended",
  "tip_received",
  "transfer_received",
  "judge_withdrawn",
  "points_review",
  "points_status",
  "points_breaker",
] as const;
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number];

/**
 * Every kind a notice is written as: the switches, 等的红包开放了 and
 * 红包广场有新红包 (each its own button, a 微通知 set aside for it), and what
 * a 判定器 says at its times (docs/judge-wake-design.md §4).
 */
export type NoticeKind =
  | NoticeCategory
  | "opening_watch"
  | "square_watch"
  | "judge_wake"
  /** A reminder they turned on (docs/judge-hooks-design.md §5). */
  | "judge_reminder"
  /** 小程序's 测试页 (docs/mini-app-design.md §11): the 站长's own. */
  | "mini_test";

export type NoticeGroup = "claim" | "send" | "money" | "judge" | "points";

export const NOTICE_GROUPS: { id: NoticeGroup; title: string }[] = [
  { id: "claim", title: "领红包" },
  { id: "send", title: "发红包" },
  { id: "money", title: "打赏和转账" },
  { id: "judge", title: "判定器" },
  { id: "points", title: "三方积分" },
];

export const NOTICE_SWITCHES: {
  id: NoticeCategory;
  group: NoticeGroup;
  title: string;
  /** When it is sent, under the switch. */
  hint: string;
}[] = [
  {
    id: "draw_won",
    group: "claim",
    title: "限时开奖中了",
    hint: "你报名的限时开奖开奖了，而且你中了。",
  },
  {
    id: "payout_failed",
    group: "claim",
    title: "领到的奖励发放失败",
    hint: `你领到的奖励发放已终止：红包作者的 Credit 余额不足，自动重试 ${PAYOUT_FUNDS_WAIT_DAYS} 天仍未成功；或者这一份超过了作者每天能发出的额度，第二天重试仍未成功；或者系统未能把这份奖励转入你的🐟额；或者 Credit 站拒绝了这笔付款。`,
  },
  {
    id: "payout_stuck",
    group: "send",
    title: "奖励发放暂停",
    hint: "有人领取后，因你的 Credit 余额不足或今日额度已用完，奖励暂未发放。余额不足时，私信里会写明自动重试到什么时候。每次暂停只提醒一次。",
  },
  {
    id: "payout_key",
    group: "send",
    title: "商户密钥失效",
    hint: "有人领取后，因你的 LDC 商户密钥没有通过检查，奖励暂未发放。私信里会写明是哪个商户、影响哪些红包、去哪里更新密钥。每次失效只提醒一次。",
  },
  {
    id: "payout_stopped",
    group: "send",
    title: "奖励发放已终止",
    hint: `你的 Credit 余额不足持续 ${PAYOUT_FUNDS_WAIT_DAYS} 天，未发放的奖励终止发放，用这个商户发的进行中红包结束；或者有一份奖励超过了你每天能发出的额度，第二天重试仍未成功，这一份终止发放。`,
  },
  {
    id: "schedule_failed",
    group: "send",
    title: "定时开放没开成",
    hint: "定时开放的红包到点没开成，退回了草稿。",
  },
  {
    id: "judge_paused",
    group: "send",
    title: "判定器出错，暂停领取",
    hint: "你的红包的判定器连续 5 次出错，或者更新红包时出错，红包暂停领取。一个红包只提醒一次。",
  },
  {
    id: "hongbao_stopped",
    group: "send",
    title: "红包被站长停用",
    hint: "站长停用了你的红包。🐟额红包剩下的会退回你的🐟额。",
  },
  {
    id: "points_hongbao_ended",
    group: "send",
    title: "三方积分红包提前结束",
    hint: "用三方积分发的红包因为余额不够、密钥失效或积分下架提前结束。",
  },
  {
    id: "tip_received",
    group: "money",
    title: "收到打赏",
    hint: "每收到一笔打赏。",
  },
  {
    id: "transfer_received",
    group: "money",
    title: "收到转账",
    hint: "每收到一笔🐟额转账，包括对方退回给你的。",
  },
  {
    id: "judge_withdrawn",
    group: "judge",
    title: "判定器被撤下",
    hint: "站长把你的判定器从判定器广场撤下。",
  },
  {
    id: "points_review",
    group: "points",
    title: "审核结果",
    hint: "你添加的积分审核通过，或者被退回。",
  },
  {
    id: "points_status",
    group: "points",
    title: "被暂停、恢复、下架",
    hint: "站长暂停、恢复或下架了你添加的积分。",
  },
  {
    id: "points_breaker",
    group: "points",
    title: "接口连不上",
    hint: "你添加的积分的接口连续 5 次没有回复，积分发放暂停了。一次故障只提醒一次。",
  },
];

export function isNoticeCategory(value: unknown): value is NoticeCategory {
  return (
    typeof value === "string" &&
    (NOTICE_CATEGORIES as readonly string[]).includes(value)
  );
}

/** Why this account gets no notices: none, the 站长 (the 社区 cannot message itself), or no 隐私邮箱. */
export type NoticeAvailability = "ok" | "owner" | "no_email";

export type NoticeRecent = {
  id: string;
  subject: string;
  /** queued: still going; failed: never reached the 社区. */
  status: "queued" | "sent" | "failed";
  createdAt: string;
  sentAt: string | null;
};

export type NoticeSettingsView = {
  availability: NoticeAvailability;
  switches: Record<NoticeCategory, boolean>;
  /** Groups only some see: 判定器 for those who wrote one, 三方积分 for those who added one. */
  groups: { judge: boolean; points: boolean };
  /** The last 30 days', newest first. */
  recent: NoticeRecent[];
  /** 微通知: how many, and what they are set aside for; null while off. */
  mini: MiniPool | null;
  /** The reminders of 红包 they turned on and still to come, soonest first. */
  reminders: MyReminder[];
  /** 取消预留 was pressed: this many are 可用 again. */
  released?: number;
};

/**
 * A reminder a 红包's 判定器 offers someone (docs/judge-hooks-design.md §5):
 * told by one 微通知 set aside for that 红包, and only once they turned it on.
 */
export type JudgeReminder = {
  /** What the code named it: one a person in a 红包. */
  key: string;
  at: number;
  title: string;
  message: string;
  on: boolean;
};
/** The same on /notifications: with whose 红包 it is, always turned on. */
export type MyReminder = Pick<JudgeReminder, "key" | "at" | "title"> & {
  activityId: string;
  /** The 红包's. */
  hongbao: string;
};

/**
 * GET /api/activities/:id/reminders: theirs still to come, soonest first; of
 * someone signed out or not playing there, none. With `?key=`, once or more,
 * and as PUT /api/activities/:id/reminders is answered, where they stand with
 * those: `need` 微通知 set aside in all to have them on beside those that are,
 * `next` as JudgeNoticesView has it (`reserved` only those that do for them),
 * `able` how many of those, the soonest first, there are enough for now.
 * `now` is the site's clock then: a phone's own may be minutes off.
 */
export type RemindersView = {
  reminders: JudgeReminder[];
  need?: number;
  next?: NonNullable<JudgeNoticesView["next"]>;
  able?: number;
  now?: number;
};
/**
 * The most reminders one person has in a 红包 (kit/runtime HOOK_LIMITS): one
 * for each round of a 玩法 that takes days.
 */
export const REMINDERS_MAX = 120;
export const reminderKeysSchema = z
  .array(z.string().min(1).max(64))
  .min(1)
  .max(REMINDERS_MAX);
/**
 * One or some of theirs, all on or all off; those gone meanwhile are left
 * out. `reserve`: set aside what is missing first, all of it or none.
 */
export const reminderInputSchema = z.strictObject({
  keys: reminderKeysSchema,
  on: z.boolean(),
  reserve: z.boolean().optional(),
});
export type ReminderInput = z.infer<typeof reminderInputSchema>;

/** The 站长's view of the outbox (/admin). */
export type NoticeAdminStats = {
  /** Today in Beijing time. */
  today: { sent: number; skipped: number; failed: number; queued: number };
  /** Sending is set up: an SMTP account and its token. */
  configured: boolean;
  /**
   * Each way's allowance (§2.5): the 社区's mailbox over the last 24 hours,
   * Cloudflare's 发信 this month (Beijing time). `configured` false: that
   * way is not set up, so it sends none.
   */
  usage: {
    linuxDo: { used: number; cap: number; configured: boolean };
    cloudflare: { used: number; cap: number; configured: boolean };
  };
  failures: {
    id: string;
    kind: string;
    subject: string;
    reason: string | null;
    createdAt: string;
  }[];
};

/**
 * 开放时通知我 (§3.1) on a timed 红包 not yet open: this viewer's button
 * (null when they cannot use it: signed out, its sender, or 微通知 is off),
 * and how many will be told as it opens, shown to everyone.
 */
export type OpeningWatchView = {
  openingWatch: {
    watching: boolean;
    /** 微通知 set aside for it: 1, or 0 if it was set before 微通知. */
    reserved: number;
    /** Their 可用 微通知, and how many of those last until it opens. */
    free: number;
    fit: number;
  } | null;
  waiting: number;
  /** Asked for and not set: this many 微通知 are missing. */
  short?: number;
  /** Called off: this many are 可用 again. */
  released?: number;
};

/**
 * 红包广场's 有新红包时通知我 (§3.1): this viewer's button (null when they
 * cannot use it), and how many wait now, shown to everyone.
 */
export type SquareWatchView = {
  squareWatch: {
    watching: boolean;
    /**
     * 微通知 set aside for it; each new 红包 they may claim uses one. None
     * while watching: set before 微通知, it is told once, by mail if need be.
     */
    reserved: number;
    /** Their 可用 微通知. */
    free: number;
  } | null;
  waiting: number;
  /** Asked for and not set: this many 微通知 are missing. */
  short?: number;
  /** Called off: this many are 可用 again. */
  released?: number;
};

/**
 * GET /api/activities/:id/judge-notices (docs/judge-wake-design.md §4): the
 * 微通知 this 红包 asks this viewer to set aside before their first
 * submission, counted now, and all their 可用 (`free`, those that lapse too
 * soon among them). Null when it asks none of them: signed out, judged here
 * already, over, or 微通知 or this kind is off.
 *
 * `next`: judged here already and not settled, with a time still to come at
 * which it tells people. How many are set aside for it (with none they will
 * not be told): those that last until then, less one that what it says to
 * them now is about to use. All their 可用, and how many of those last
 * until then.
 */
export type JudgeNoticesView = {
  judgeNotices: (JudgeNoticesNeeded & { free: number; fit: number }) | null;
  next?: { reserved: number; free: number; fit: number; more: number };
  /** Asked for and not set aside: this many 微通知 are missing. */
  short?: number;
};
/**
 * The most set aside for one 红包's 判定器: one for each reminder. What it may
 * ask of a newcomer is less (JUDGE_LIMITS.notices).
 */
export const JUDGE_NOTICES_MAX = REMINDERS_MAX;
/**
 * PUT /api/activities/:id/judge-notices: at least this many set aside for it
 * in all, by someone judged there. Never fewer than there are: 取消预留 gives
 * them back.
 */
export const judgeNoticesInputSchema = z.strictObject({
  reserved: z.number().int().min(1).max(JUDGE_NOTICES_MAX),
});
/** Of what is 可用, how many will do to have `wanted` set aside in all. */
export const judgeNoticesFit = (
  next: NonNullable<JudgeNoticesView["next"]>,
  wanted: number,
) => (wanted > 1 ? next.more : next.fit);

/**
 * PUT /api/square/watch: at least this many 微通知 set aside, or 0 to call
 * it off. A page from before 微通知 sends `watching` here and below: turned
 * away, so it says nothing was saved rather than promise a mail.
 */
export const squareWatchInputSchema = z.strictObject({
  reserved: z.number().int().min(0).max(MINI_SQUARE_MAX),
});
/** PUT /api/activities/:id/opening-watch: one, or none. */
export const openingWatchInputSchema = z.strictObject({
  reserved: z.number().int().min(0).max(1),
});

/**
 * 私信通知's pace and allowances (§2.3, §2.5), set in 网站管理 → 设置: the
 * 社区 drops mail that comes too close together, and each way of sending
 * takes only so many.
 */
export type NoticePace = {
  version: number;
  /** Any two mails, whoever they go to. */
  anyGapSeconds: number;
  /** Two mails to one person. */
  samePersonGapSeconds: number;
  /** The 社区's mailbox: at most this many in any 24 hours. */
  linuxDoDailyCap: number;
  /** Cloudflare's 发信, once the 社区's is full: at most this many a month. */
  cloudflareMonthlyCap: number;
  updatedAt: string;
};

export const NOTICE_LINUX_DO_CAP_MAX = 1000;
export const NOTICE_CLOUDFLARE_CAP_MAX = 100_000;

export const updateNoticePaceSchema = z.strictObject({
  expectedVersion: z.number().int().positive().safe(),
  anyGapSeconds: z.number().int().min(0).max(600),
  samePersonGapSeconds: z.number().int().min(0).max(3600),
  linuxDoDailyCap: z.number().int().min(0).max(NOTICE_LINUX_DO_CAP_MAX),
  cloudflareMonthlyCap: z.number().int().min(0).max(NOTICE_CLOUDFLARE_CAP_MAX),
});
export type UpdateNoticePaceInput = z.infer<typeof updateNoticePaceSchema>;
