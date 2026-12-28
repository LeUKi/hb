import { z } from "zod";

// 微通知 (docs/mini-app-design.md §11): the 社区 sends one private message
// for each time someone agrees in the mini app. Agreeing gives a permit (to
// people, 1 条), good for one message within 30 days; 红包站 keeps it and
// spends it when there is something to tell. Beside it, what 红包站 tells the
// mini app without a new version: 公告 with a way to 红包站.

/** The first mini app version with 微通知. */
export const MINI_NOTICE_VERSION = "0.3.0";
/** Launch parameter: `?page=test` is 测试页, for the 站长 alone. */
export const MINI_APP_PAGE_PARAM = "page";
/**
 * `?page=notice&for=…[&hb=…][&n=…]`: the page that adds 微通知, for what
 * `for` names (a MiniPermitFor's kind), `n` to be set aside for it in all.
 * The app passes them on as they are; a version from before it opens its
 * home or that 红包.
 */
export const MINI_NOTICE_PAGE = "notice";
export const MINI_NOTICE_FOR_PARAM = "for";
export const MINI_NOTICE_COUNT_PARAM = "n";
/** The manifest's template: a title and a text, whatever they say. */
export const MINI_NOTICE_TEMPLATE = "message";
/**
 * Permits one person may have waiting at once, whatever for: a guard against
 * abuse that nobody comes near. 可用 has no limit of its own.
 */
export const MINI_PERMIT_MAX = 500;
/**
 * The most set aside for 红包广场: it takes one with every new 红包, and is
 * not to leave no room for anything else. Whoever has more keeps them.
 */
export const MINI_SQUARE_MAX = 20;

/** What can be sent this way; each has its own switch in 网站管理. */
export const MINI_NOTICE_KINDS = [
  "opening",
  "draw",
  "square",
  "judge",
] as const;
export type MiniNoticeKind = (typeof MINI_NOTICE_KINDS)[number];

/**
 * What a permit can be set aside for (已预留): one timed 红包's opening, one
 * 限时开奖's result, 红包广场's new 红包, or what one 红包's 判定器 says to
 * them at its times (docs/judge-wake-design.md §4).
 */
export const miniReservedForSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("square") }),
  z.strictObject({ kind: z.literal("opening"), id: z.uuid() }),
  z.strictObject({ kind: z.literal("draw"), id: z.uuid() }),
  z.strictObject({ kind: z.literal("judge"), id: z.uuid() }),
]);
export type MiniReservedFor = z.infer<typeof miniReservedForSchema>;
/** One of those, or anything (可用). */
export const miniPermitForSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("any") }),
  miniReservedForSchema,
]);
export type MiniPermitFor = z.infer<typeof miniPermitForSchema>;

/**
 * As it is kept: "any", "square", "opening:<红包>", "draw:<红包>",
 * "judge:<红包>"; and "square:<红包>" once 红包广场's is spent on that 红包 and not yet sent.
 */
export const miniPermitForKey = (what: MiniPermitFor) =>
  "id" in what ? `${what.kind}:${what.id.toLowerCase()}` : what.kind;

/** POST /api/mini/permit: what the 社区 gave the app when they agreed. */
export const miniPermitSchema = z.strictObject({
  template: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
  token: z.string().min(1).max(8192),
  deliveryUrl: z.url().max(2048),
  expiresAt: z.number().int().positive().safe(),
  for: miniPermitForSchema,
  forumUser: z
    .strictObject({
      username: z.string().regex(/^[\p{L}\p{N}._-]{1,60}$/u),
      name: z.string().max(100),
    })
    .optional(),
});
export type MiniPermitInput = z.infer<typeof miniPermitSchema>;

/**
 * The same on Stage, where the 社区 gives a sandbox build no permits: one to
 * practise with, used like any other but posted nowhere. The published site
 * refuses it.
 */
export const miniPracticeSchema = z.strictObject({
  practice: z.literal(true),
  ...miniPermitSchema.pick({ for: true, forumUser: true }).shape,
});
export type MiniPracticeInput = z.infer<typeof miniPracticeSchema>;

/** Something the app can offer to tell them, in 红包站's words. */
export type MiniNoticeAsk = {
  for: MiniPermitFor;
  /** The manifest's template, and the reason the 社区 shows as it asks. */
  template: string;
  reason: string;
  title: string;
  button: string;
  /**
   * Said instead of the button once `on`: they agreed already, or have the
   * most one may keep.
   */
  done: string;
  on: boolean;
};

/**
 * Someone's 微通知: `ready` 条 in all, the `free` ones (可用) not set aside
 * for anything (已预留 is the rest), and when the first one lapses. A free
 * one in its last day is left out: too late to set aside.
 */
export type MiniPermitCount = {
  ready: number;
  free: number;
  soonest: number | null;
};

/** Someone's 微通知 as /notifications shows it: and what 已预留 is for. */
export type MiniPool = MiniPermitCount & {
  reserved: {
    for: MiniReservedFor;
    count: number;
    /** Its 红包's; null for 红包广场. */
    title: string | null;
  }[];
};

/** POST /api/me/notifications/release: 取消预留. */
export const releaseNoticesSchema = z.strictObject({
  for: miniReservedForSchema,
});

export type MiniNotices = MiniPermitCount & { asks: MiniNoticeAsk[] };

/** What the page that adds 微通知 says, every word of it 红包站's. */
export type MiniNoticeAdd = {
  title: string;
  /** What they are for, and how it goes. */
  lines: string[];
  /** How things stand (“还差 1 条”), or why none can be added. */
  status: string;
  /** How many more it takes; 0: enough, or none can be added. */
  missing: number;
  /** Said once there are enough. */
  enough: string | null;
  /** The button; null: no more to add, `status` says why. */
  ask: MiniNoticeAsk | null;
  /** Stage: press gives one to practise with, without asking the 社区. */
  practice: boolean;
};

/** Where a 公告 shows in the mini app. */
export const MINI_BOARD_PLACES = ["home", "hongbao"] as const;
export type MiniBoardPlace = (typeof MINI_BOARD_PLACES)[number];
/** As 网站管理 names them, in 设置 and in 操作记录. */
export const MINI_BOARD_PLACE_LABELS: Record<MiniBoardPlace, string> = {
  home: "小程序首页",
  hongbao: "每个红包下面",
};

/** A 公告 as the app shows it: a line, and maybe a button to 红包站. */
export type MiniBoardItem = {
  id: string;
  text: string;
  /** `to`: a path on 红包站, opened through /magic. */
  button: { label: string; to: string } | null;
};

/**
 * GET /api/mini/extras?place=&id=: what 红包站 has to add to the page the
 * app shows (its home, or a 红包 by id), read once beside it; and
 * `place=notice&for=&id=&n=`, the page that adds 微通知. Not beside a
 * 打赏卡: those sit on people's profiles, seen all day.
 */
export type MiniExtras = {
  /** Null while 微通知 is off. */
  notices: MiniNotices | null;
  /** For `place=notice` alone; null while 微通知 is off. */
  add?: MiniNoticeAdd | null;
  board: MiniBoardItem[];
  /** 发红包 is open to them in the app; else it is on 红包站 alone. */
  send: boolean;
  /** 测试页 is theirs to open. */
  tester: boolean;
};

const versionText = z
  .string()
  .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/, "版本号要写成 0.3.0 这样");

/** A 公告 as the 站长 writes it. */
export const miniBoardEntrySchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/i),
    places: z.array(z.enum(MINI_BOARD_PLACES)).min(1, "选至少一个显示的位置"),
    text: z
      .string()
      .trim()
      .min(1, "公告不能为空")
      .max(100, "公告最多 100 个字"),
    label: z.string().trim().max(12, "按钮文字最多 12 个字"),
    /** A path on 红包站; empty: no button. */
    to: z
      .string()
      .trim()
      .max(500)
      .regex(/^(\/(?!\/)[^\\]*)?$/, "地址要以 / 开头，是红包站里的页面")
      // As /mini/hop takes them (safeRelativeReturnTo).
      .refine(
        (to) => !/%(?:2f|5c)/iu.test(to.split(/[?#]/u, 1)[0] ?? ""),
        "地址里不能有转义的斜线",
      ),
    /** Only versions up to this one see it (新功能 the older ones lack). */
    maxVersion: versionText.nullable(),
    on: z.boolean(),
  })
  .refine((entry) => Boolean(entry.label) === Boolean(entry.to), {
    message: "按钮文字和按钮地址要一起填",
    path: ["label"],
  });
export type MiniBoardEntry = z.infer<typeof miniBoardEntrySchema>;
export const MINI_BOARD_MAX = 5;

/** 网站管理 → 设置 → 社区小程序. */
export type MiniSettings = {
  version: number;
  noticesOn: boolean;
  kinds: Record<MiniNoticeKind, boolean>;
  /** 发红包 in the app (docs/mini-app-design.md §13); off, the 站长 alone. */
  sendOn: boolean;
  board: MiniBoardEntry[];
  updatedAt: string;
};
export const updateMiniSettingsSchema = z.strictObject({
  expectedVersion: z.number().int().positive().safe(),
  noticesOn: z.boolean(),
  kinds: z.strictObject({
    opening: z.boolean(),
    draw: z.boolean(),
    square: z.boolean(),
    /** Left out by a page from before it, here and below: as it is. */
    judge: z.boolean().optional(),
  }),
  sendOn: z.boolean().optional(),
  board: z.array(miniBoardEntrySchema).max(MINI_BOARD_MAX),
});
export type UpdateMiniSettingsInput = z.infer<typeof updateMiniSettingsSchema>;

/** POST /api/mini/test: 测试页's one endpoint, for the 站长 alone. */
export const miniTestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read") }),
  z.strictObject({
    action: z.literal("send"),
    permitId: z.string().max(64),
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(2000),
    delaySeconds: z.number().int().min(0).max(3600),
  }),
]);
export type MiniTestInput = z.infer<typeof miniTestSchema>;
export type MiniPermitState = "ready" | "sending" | "used" | "dead";
export type MiniTestView = {
  /** What the 社区 answered to a “现在发”, as it said it. */
  answer?: { status: number; code: string | null };
  /** The app's version and channel, as the 社区 signed them. */
  version: string;
  channel: string;
  noticesOn: boolean;
  permits: {
    id: string;
    state: MiniPermitState;
    reservedFor: string | null;
    /** The 社区's last answer about it, when it was not taken. */
    lastCode: string | null;
    createdAt: number;
    expiresAt: number;
  }[];
  sent: {
    id: string;
    subject: string;
    status: "queued" | "sent" | "skipped" | "failed";
    reason: string | null;
    createdAt: number;
    sentAt: number | null;
  }[];
};
