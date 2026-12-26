// 小程序里发红包 (docs/mini-app-design.md §13): 固定均分 and 拼手气 with the
// settings used most, made and opened in one go. 更多设置 are described by
// the server (MiniSendField) and drawn by the app as described, so a new one
// needs no new version; anything else is set on 红包站.
import { z } from "zod";
import type { PublicActivity } from "./index";

/** 从哪发: the two a mini app can pay from without a key typed into it. */
export type MiniSendFunding = "merchant" | "balance";
export type MiniSendMode = "fixed" | "random";

/** A page of 红包站 (a path, opened through /magic) and its button. */
export type MiniSiteLink = { label: string; to: string };

export type MiniSendSource = {
  key: MiniSendFunding;
  title: string;
  description: string;
  /** It can pay for a 红包 now; if not, `text` says why. */
  ok: boolean;
  text: string;
  /** Where on 红包站 it is set up or managed. */
  link: MiniSiteLink | null;
  /** 🐟额 可用, in 分; null for a merchant, whose funds are not known here. */
  availableMinor: number | null;
  /** The most one share may be here, in 分 (每人上限), or none. */
  maxShareMinor: number | null;
  /** Written after its amounts. */
  unit: string;
};

export type MiniSendValue = string | number | boolean;

/**
 * Shown only while another value is one of these: another field's by its
 * key, or `mode`, `funding`, `participation` of the form itself.
 */
export type MiniSendWhen = { key: string; in: MiniSendValue[] };

type FieldBase = { key: string; label: string; when?: MiniSendWhen[] };
/**
 * One of 更多设置, as the app draws it. A version that does not know a
 * `type` leaves it out, says so, and points to 红包站; the server then
 * takes its default.
 */
export type MiniSendField =
  | (FieldBase & { type: "switch"; hint?: string; default: boolean })
  | (FieldBase & {
      type: "choice";
      hint?: string;
      default: string;
      options: { value: string; title: string; description: string }[];
    })
  | (FieldBase & {
      type: "text";
      hint?: string;
      default: string;
      placeholder?: string;
      maxCharacters: number;
      /** More than one: a box of so many lines. */
      lines?: number;
      input?: "text" | "url";
    })
  | (FieldBase & {
      type: "number";
      hint?: string;
      default: number;
      min: number;
      max: number;
      unit?: string;
    })
  /** Words alone, maybe with a page of 红包站: nothing to fill in. */
  | (FieldBase & { type: "note"; text: string; link?: MiniSiteLink });

/** The types this version draws. */
export const MINI_SEND_FIELD_TYPES = [
  "switch",
  "choice",
  "text",
  "number",
  "note",
] as const;

/** Whether a field stands with the values beside it. */
export function miniFieldShown(
  field: { when?: MiniSendWhen[] },
  values: Record<string, MiniSendValue | undefined>,
) {
  return (field.when ?? []).every(({ key, in: allowed }) => {
    const value = values[key];
    return value !== undefined && allowed.includes(value);
  });
}

/**
 * GET /api/mini/send-options: what a 红包 can be sent with here. A stopped
 * account is refused (ACCOUNT_INACTIVE), as in sending.
 */
export type MiniSendOptions = {
  /**
   * In place of the form, for someone who cannot send here yet: 网站管理 has
   * it off, or they have to sign in on 红包站 once before the first one (an
   * account made by a claim here has only the name the app was told).
   */
  instead: { text: string; link: MiniSiteLink } | null;
  /** A sandbox build on the production site: nothing is sent. */
  lookOnly: boolean;
  sources: MiniSendSource[];
  fields: MiniSendField[];
  limits: {
    titleCharacters: number;
    infoCharacters: number;
    passwords: number;
    count: number;
    deadlineDays: number;
  };
  /**
   * What is only on 红包站, under 玩法. Its links are all to 发红包 there,
   * and take what is filled in here with them.
   */
  more: {
    title: string;
    /** 玩法 of its own; an `icon` a version does not know is a plain one. */
    modes: { icon: string; title: string; text: string; to: string }[];
    text: string;
    link: MiniSiteLink;
    /** At the foot of 更多设置. */
    rest: { text: string; link: MiniSiteLink };
  };
};

/**
 * POST /api/mini/send. Shape only: the 红包 itself is checked by the rules
 * 红包站's own form goes through (newActivityInputSchema, createActivity,
 * openActivity).
 */
export const miniSendSchema = z.strictObject({
  /**
   * The same one again is the 红包 made by the first, never a second. One
   * not open yet and changed on 红包站 since is not opened: a `draft` with
   * the version it has now, for /mini/send-open.
   */
  requestId: z.uuid(),
  funding: z.enum(["merchant", "balance"]),
  mode: z.enum(["fixed", "random"]),
  /** All shares together. */
  totalAmount: z.string().max(20),
  count: z.number().int(),
  participation: z.enum(["password", "direct"]),
  passwords: z.array(z.string().max(100)).max(100),
  /** Empty: named after what it is (miniSendTitle). */
  title: z.string().max(1000),
  beforeInfo: z.string().max(20_000),
  deadline: z.strictObject({
    value: z.number().int().positive(),
    unit: z.enum(["minutes", "hours", "days"]),
  }),
  /** 更多设置 by key; one left out has its default. */
  more: z.record(
    z.string().max(40),
    z.union([z.string().max(20_000), z.number(), z.boolean()]),
  ),
});
export type MiniSendInput = z.infer<typeof miniSendSchema>;

/**
 * POST /api/mini/send-open: a draft of theirs opened. `waiting`: only
 * asking whether the 商户's key check is through, which opens it once it is
 * and never starts another check. One changed on 红包站 since `version` is
 * not opened: it comes back a `draft` with the version it has now.
 */
export const miniSendOpenSchema = z.strictObject({
  id: z.uuid(),
  version: z.number().int().positive(),
  waiting: z.boolean(),
});
export type MiniSendOpenInput = z.infer<typeof miniSendOpenSchema>;

/**
 * What is known to have become of it. `checking`: saved, its 商户's key is
 * being checked before it opens, which it does only when asked again (with
 * `waiting`); `draft`: saved but not opened, for `reason`, `version` being
 * its version now. When 红包站 cannot tell whether it opened, it answers 5xx
 * instead: the same request again is safe, and finds out.
 */
export type MiniSendResult = {
  state: "opened" | "checking" | "draft";
  id: string;
  version: number;
  reason: string | null;
  activity: PublicActivity;
};

/** The title one with none gets, as 红包站's form names it. */
export const miniSendTitle = (mode: MiniSendMode, count: number | null) =>
  `${mode === "random" ? "拼手气红包" : "均分红包"}${count ? ` · ${count} 份` : ""}`;
