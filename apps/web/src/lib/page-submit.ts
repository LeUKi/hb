import type { PageIdentity } from "@hb/contracts";
import { atom, type useStore } from "jotai";

/**
 * 网页的许可 (docs/page-identity-design.md §3): the 附带网页 knowing who the
 * viewer is (hb.identity()) and, on a 代码判定红包, submitting for them
 * (hb.submit(), docs/judge-page-design.md §3.3), asked together the first
 * time the page wants either, once per account, 红包 and site, in
 * PagePermissionDialog. 不允许 is not kept: the next one asks again.
 */
export type PagePermissionRequest = {
  /** The page's host name, as the dialog names it. */
  site: string;
  /** A 代码判定红包: submitting is asked too. */
  code: boolean;
  resolve: (allow: boolean) => void;
};

export const pagePermissionAtom = atom<PagePermissionRequest | null>(null);

type Store = ReturnType<typeof useStore>;

/** Allowed in this browser, newest last. Only this browser's. */
const ALLOWED = "hb.page-allow";
/**
 * 让这个网页替你提交？ as it was asked before 2026-11-01: submitting only,
 * never who they are.
 */
const SUBMIT_ONLY = "hb.page-submit";
const ALLOWED_MAX = 200;
/** Where storage is not kept (a private window): this load's. */
const allowedNow = new Set<string>();

function listOf(name: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(name) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

/** Counts what was allowed on this page: hb.me().allowed reads it again. */
export const pageAllowsAtom = atom(0);

/**
 * hb.me().allowed (docs/judge-protocol-additions.md §2): this account has
 * allowed the page in this browser, so hb.identity() and hb.submit() ask
 * nothing. Allowed before 2026-11-01, for submitting only, is not it.
 */
export function pageAllowed(
  userId: string,
  activityId: string,
  origin: string,
) {
  const key = `${userId} ${activityId} ${origin}`;
  return allowedNow.has(key) || listOf(ALLOWED).includes(key);
}

function remember(key: string) {
  allowedNow.add(key);
  try {
    localStorage.setItem(
      ALLOWED,
      JSON.stringify(
        [...listOf(ALLOWED).filter((saved) => saved !== key), key].slice(
          -ALLOWED_MAX,
        ),
      ),
    );
  } catch {
    // Kept for this load only.
  }
}

/**
 * True once allowed (submitting, also as allowed before 2026-11-01), or
 * when the dialog says 允许; false when it says no.
 */
export async function askPagePermission(
  store: Store,
  {
    userId,
    activityId,
    origin,
    code,
    want,
  }: {
    userId: string;
    activityId: string;
    origin: string;
    code: boolean;
    want: "identity" | "submit";
  },
) {
  const key = `${userId} ${activityId} ${origin}`;
  if (
    pageAllowed(userId, activityId, origin) ||
    (want === "submit" && listOf(SUBMIT_ONLY).includes(key))
  )
    return true;
  store.get(pagePermissionAtom)?.resolve(false);
  const allow = await new Promise<boolean>((resolve) => {
    let settled = false;
    store.set(pagePermissionAtom, {
      site: new URL(origin).hostname,
      code,
      resolve: (answer) => {
        if (settled) return;
        settled = true;
        store.set(pagePermissionAtom, null);
        resolve(answer);
      },
    });
  });
  if (allow) {
    remember(key);
    store.set(pageAllowsAtom, (count) => count + 1);
  }
  return allow;
}

/** Why `hb.submit()` was not judged (§11.8 没判定的原因). */
export type PageSubmitReason =
  | "denied"
  | "login"
  | "cooldown"
  | "busy"
  | "human_check"
  /** 判定器微通知 not set aside (docs/judge-wake-design.md §4). */
  | "notices"
  | "not_in_scope"
  /** 参加 (docs/judge-hooks-design.md §2): first, done, or not let in. */
  | "not_joined"
  | "already_joined"
  | "refused"
  | "already_claimed"
  | "not_open"
  | "ended"
  | "paused"
  | "judge_failed"
  | "try_later"
  | "invalid_input"
  | "unconfirmed"
  | "away"
  | "not_code"
  | "error";

/** What the page gets back: the outcome only, for it to word itself. */
/**
 * Protocol 5 (docs/multi-prize-design.md §4.4): what a judgment moved for
 * the one judged — signed, as "-0.20" — their 待结算 after, and whether it
 * settled them.
 */
export type PageMoved = { added: string; pending: string; settled: boolean };

export type PageSubmitResult =
  | ({
      judged: true;
      claimed: true;
      amount: string;
      /** "LDC", "🐟", or a 三方积分's unit. */
      unit: string;
      reply?: string;
    } & Partial<PageMoved>)
  | ({ judged: true; claimed: false; reply?: string } & Partial<PageMoved>)
  | {
      judged: false;
      reason: PageSubmitReason;
      seconds?: number;
      message?: string;
    };

export const notJudged = (
  reason: PageSubmitReason,
  more: { seconds?: number; message?: string } = {},
): PageSubmitResult => ({ judged: false, reason, ...more });

/**
 * Why `hb.fill()` did not fill the box (§11.11): what the 红包 page can
 * tell by itself, without asking the server.
 */
export type PageFillReason =
  | "no_input"
  | "login"
  | "not_open"
  | "ended"
  | "paused"
  | "already_claimed"
  | "not_in_scope"
  /** 参加 comes first: nothing is typed for it. */
  | "not_joined"
  | "busy"
  | "invalid_input"
  | "away";

export type PageFillResult =
  | { filled: true }
  | { filled: false; reason: PageFillReason; message?: string };

export const notFilled = (
  reason: PageFillReason,
  message?: string,
): PageFillResult => ({
  filled: false,
  reason,
  ...(message ? { message } : {}),
});

/**
 * Why `hb.share()` opened no 分享 (docs/liebian-design.md §1.2): off its
 * 红包's page, something already open over the window, or a 链接参数 or
 * line that breaks the rules (the SDK checks them first).
 */
export type PageShareReason = "away" | "busy" | "bad_text";

export type PageShareResult =
  | { shared: true }
  | { shared: false; reason: PageShareReason };

export const notShared = (reason: PageShareReason): PageShareResult => ({
  shared: false,
  reason,
});

/**
 * Why `hb.reserve()` set nothing aside (docs/judge-wake-design.md §4):
 * closed (`notices`, as hb.submit() has it), nothing submitted there yet,
 * nothing more to be told of (微通知 off, no time to come, settled, over),
 * or nobody was asked (`busy`: something else is open, or the last one was
 * closed only just now).
 */
export type PageReserveReason =
  | "notices"
  | "not_joined"
  | "unavailable"
  | "login"
  | "away"
  | "busy"
  | "error";

/** `notices`: how many are set aside for this 红包 now, in all. */
export type PageReserveResult =
  | { reserved: true; notices: number }
  | { reserved: false; reason: PageReserveReason; message?: string };

export const notReserved = (
  reason: PageReserveReason,
  message?: string,
): PageReserveResult => ({
  reserved: false,
  reason,
  ...(message ? { message } : {}),
});

/**
 * Why `hb.remind()` changed nothing (docs/judge-hooks-design.md §5): as
 * `hb.reserve()`; `notices` says how many 微通知 are missing. `gone`: none
 * of those reminders is there any more, or their time has passed.
 */
export type PageRemindReason = PageReserveReason | "gone";

/**
 * `on`: whether it is turned on now. `missing`: of several, only the first
 * are, as they chose with too few 微通知 for all: this many more it takes.
 */
export type PageRemindResult =
  | { saved: true; on: boolean; missing?: number }
  | {
      saved: false;
      reason: PageRemindReason;
      missing?: number;
      message?: string;
    };

export const notReminded = (
  reason: PageRemindReason,
  more: { missing?: number; message?: string } = {},
): PageRemindResult => ({ saved: false, reason, ...more });

/** Why `hb.identity()` gave no token (docs/page-identity-design.md §4). */
export type PageIdentityReason =
  | "login"
  | "denied"
  | "away"
  | "busy"
  | "unavailable"
  | "error";

/** A token for the page's own server, or why there is none. */
export type PageIdentityResult =
  | ({ identified: true } & PageIdentity)
  | { identified: false; reason: PageIdentityReason; message?: string };

export const notIdentified = (
  reason: PageIdentityReason,
  message?: string,
): PageIdentityResult => ({
  identified: false,
  reason,
  ...(message ? { message } : {}),
});
