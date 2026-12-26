import type { useRouter } from "@tanstack/react-router";
import { pageIndex } from "./back-layers";

type Router = ReturnType<typeof useRouter>;

declare module "@tanstack/history" {
  interface HistoryState {
    /** The omnibox is expanded into the command box over the current view. */
    omnibox?: "expanded";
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

/** What the 附带网页 asked 分享 to carry. */
export type PageShare = { text?: string };

type Overlay = {
  omnibox?: "expanded";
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

/**
 * Close by going back when the overlay entry sits right after the entry it
 * was opened from; otherwise (e.g. after a reload) drop the state in place so
 * closing never leaves the site.
 */
export function closeOverlay(router: Router) {
  const { href, state } = router.history.location;
  const {
    __TSR_index,
    __TSR_key,
    key,
    omnibox,
    panel,
    panelFor,
    share,
    overlayBase,
    ...rest
  } = state;
  if (!omnibox && !panel) return;
  if (overlayBase !== undefined && pageIndex(state) === overlayBase + 1) {
    router.history.back();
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
