import type { useRouter } from "@tanstack/react-router";
import { pageIndex } from "./back-layers";

type Router = ReturnType<typeof useRouter>;

declare module "@tanstack/history" {
  interface HistoryState {
    /** The omnibox is expanded into the command box over the current view. */
    omnibox?: "expanded";
    /**
     * The expanded box's 作用域 (02 §4), null for none: opened again by a
     * reload or by 前进, it is still that 红包's.
     */
    omniScope?: BoxScope | null;
    /**
     * A panel is open over the window: 用户卡片, 名单弹窗, 说明弹窗, 更多设置,
     * 分享 (05 §5), or a 代码判定红包's 我的提交 and 代码 (05 §3, §9).
     */
    panel?: Panel;
    /**
     * The 红包 a 名单弹窗 opened from a list is about (红包记录); on the
     * 红包 page it is the page's own.
     */
    panelFor?: string;
    /**
     * 分享 asked by the 附带网页 (`hb.share()`, docs/liebian-design.md
     * §1.2): its line first.
     */
    share?: PageShare;
    /** History index of the entry the overlay was opened from. */
    overlayBase?: number;
  }
}

export type Panel =
  | "account"
  | "roster"
  | "raises"
  | "note"
  | "settings"
  | "judgments"
  | "announcements"
  | "code"
  | "share";

/** One 红包 the omnibox is scoped to, and what for (omnibox/state.ts). */
export type BoxScope = { id: string; purpose: "claim" | "verify" | "code" };

/** What the 附带网页 asked 分享 to carry. */
export type PageShare = { text?: string };

type Overlay = {
  omnibox?: "expanded";
  omniScope?: BoxScope | null;
  panel?: Panel;
  panelFor?: string;
  share?: PageShare;
};

/** Push an overlay as its own history entry so system back closes it. */
export function openOverlay(router: Router, overlay: Overlay) {
  const { href, state } = router.history.location;
  const {
    __TSR_index,
    __TSR_key,
    key,
    omnibox,
    omniScope,
    panel,
    panelFor,
    share,
    overlayBase,
    ...rest
  } = state;
  router.history.push(href, {
    ...rest,
    ...overlay,
    overlayBase: pageIndex(state),
  });
}

/** A step back in history has been taken by then. */
const BACK_MS = 300;

/**
 * Close by going back when the overlay entry sits right after the entry it
 * was opened from; otherwise (e.g. after a reload) drop the state in place so
 * closing never leaves the site. `inPlace`: nobody pressed anything, the
 * page just stays where it is.
 *
 * A 附带网页 puts entries of its own in this same history (pushState, #):
 * going back then takes one of those and the overlay stays, so a moment
 * later it is dropped in place all the same.
 */
export function closeOverlay(router: Router, inPlace = false) {
  const { href, state } = router.history.location;
  const {
    __TSR_index,
    __TSR_key,
    key,
    omnibox,
    omniScope,
    panel,
    panelFor,
    share,
    overlayBase,
    ...rest
  } = state;
  if (!omnibox && !panel) return;
  if (
    !inPlace &&
    overlayBase !== undefined &&
    pageIndex(state) === overlayBase + 1
  ) {
    router.history.back();
    window.setTimeout(() => {
      if (router.history.location.state.__TSR_key === __TSR_key)
        closeOverlay(router, true);
    }, BACK_MS);
  } else {
    router.history.replace(href, rest);
  }
}

/** Replace the open overlay with another one, keeping its base entry. */
export function switchOverlay(router: Router, overlay: Overlay) {
  const { href, state } = router.history.location;
  const {
    __TSR_index,
    __TSR_key,
    key,
    omnibox,
    omniScope,
    panel,
    panelFor,
    share,
    overlayBase,
    ...rest
  } = state;
  if (!omnibox && !panel) {
    openOverlay(router, overlay);
    return;
  }
  router.history.replace(href, { ...rest, ...overlay, overlayBase });
}
