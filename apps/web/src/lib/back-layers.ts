import type { HistoryState, RouterHistory } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { onPhoneNow } from "../components/shell/window-info";
import { plain } from "./history-trail";

// On a phone, back closes the page dialog on top, and only with none left
// does it leave the page (docs/redesign/07-pages.md §1). Each one open has a
// history entry of its own over the page's: the same address and a copy of
// its state, `layer` counting them. A dialog that closes takes its entry
// along, so the next back is the page's. A panel (lib/overlay.ts) opened over
// them has its own entry over theirs, as it has over a page.
//
// Going back finishes later (popstate), and a push or a replace sent
// meanwhile would land on the wrong entry. So the history the whole site
// writes through is wrapped here: what comes while it moves waits until it
// has arrived. On anything but a phone no dialog has an entry, and every
// call goes straight through.

declare module "@tanstack/history" {
  interface HistoryState {
    /** How many page dialogs are open over the page here; absent: none. */
    layer?: number;
    /** On a panel's entry: how many of them were open when it opened. */
    under?: number;
  }
}

type Layer = {
  /** Working: it cannot close now. */
  busy: () => boolean;
  /** Back closes it; `swiped`: the phone has already slid it away. */
  close: (swiped: boolean) => void;
  /** Back was pressed while it was busy. */
  refuse: () => void;
};

/** Those open now, the lowest first. */
const stack: Layer[] = [];
/**
 * Those of the page just left. It is there until it has faded out: gone back
 * to before that, it has them open still.
 */
let behind: { path: string; layers: Layer[] } = { path: "", layers: [] };
/** The stack or the entries changed: they are made even in a moment. */
let changed = () => {};
/** The last step was a swipe, which the phone drew itself. */
let swiped = false;
// Here and not below: a window's events reach its listeners in the order
// they were added, and this one has to come before the router's history.
window.addEventListener("popstate", (event) => {
  swiped = event.hasUAVisualTransition === true;
});

/**
 * The history index of the page's own entry, under its dialogs'; with a panel
 * open, of the panel's.
 */
export function pageIndex({
  __TSR_index,
  layer = 0,
  under = 0,
}: {
  __TSR_index: number;
  layer?: number;
  under?: number;
}) {
  return __TSR_index - (layer - under);
}

const bare = ({ layer, under, ...state }: HistoryState = {}): HistoryState =>
  state;
const pathOf = (href: string) => plain(href.replace(/[?#].*$/, ""));
/** Ours stay on the page: nothing to ask about, so written at once. */
const ours = { ignoreBlocker: true };

/**
 * Wraps the router's history: once, before the router listens to it, so a
 * page reads where a step ended and not the entries on the way.
 */
export function watchBackLayers(history: RouterHistory) {
  const { push, replace, go, back, forward } = history;
  const index = () => history.location.state.__TSR_index;
  const depth = () => history.location.state.layer ?? 0;
  const where = () => {
    const page = pageIndex(history.location.state);
    return {
      page,
      path: plain(history.location.pathname),
      depth: depth(),
      /** The dialogs' entries over the page's own, or the panel's. */
      above: index() - page,
    };
  };
  let at = where();
  /** The timer of a step of the site's own on its way; 0 when none is. */
  let moving = 0;
  /** What was asked for meanwhile, in order. */
  const waiting: (() => void)[] = [];
  /**
   * What was written into the address over a dialog (筛选, 施工's 新建): the
   * page's own entry, under it, is given it too on the way down. Without a
   * `state`, written on a panel's entry, whose state is not the page's.
   */
  let carry: { page: number; href: string; state?: HistoryState } | null = null;
  let settling = 0;

  /**
   * Writes the entry shown, its key kept: the page's scroll position is kept
   * by it (view-stage.tsx), and what follows at once (a dialog's entry, the
   * next page) leaves the page no time to take it along to a new one.
   */
  const rewrite = (href: string, state: HistoryState) => {
    const { key, __TSR_key, __TSR_index } = history.location.state;
    const kept = { key, __TSR_key, __TSR_index };
    window.history.replaceState({ ...state, ...kept }, "", href);
  };

  const setOff = (steps: number, options?: Parameters<typeof go>[1]) => {
    // Written first: a step counts from the entry the browser is on.
    history.flush();
    // The 附带网页's own entries are in the same history: when one of those
    // went back instead, nothing arrives here.
    moving = window.setTimeout(arrive, 1000);
    go(steps, options);
  };
  function arrive() {
    window.clearTimeout(moving);
    moving = 0;
    while (waiting.length > 0 && !moving) {
      waiting.shift()?.();
      // Written before the next: a replace and a push in one moment become
      // one entry.
      history.flush();
    }
    changed();
  }

  /** As many entries as there are dialogs open. */
  const settle = () => {
    settling = 0;
    if (moving) return;
    history.flush();
    // 还有没保存的修改 is asking: the browser already stands on the entry it
    // would go to, and one put there would cut off the way back.
    if (window.history.state?.__TSR_index !== index()) return;
    const { above } = where();
    const over = depth() - stack.length;
    if (over > 0 && above > 0) return setOff(-Math.min(over, above));
    const { href, hash, state } = history.location;
    if (over > 0) {
      // Closed by itself under a panel, which stays open: the entry it leaves
      // there is passed on the way back.
      const under = stack.length;
      rewrite(href, { ...state, layer: under, under });
    } else if (over < 0 && depth() === 0 && hash) {
      // An address with #… is scrolled to at every new entry, by the router
      // and by hash-target.ts, and at every step back by the browser itself:
      // not for a dialog, nor on the way back from it.
      window.history.scrollRestoration = "manual";
      rewrite(href, { ...state, __hashScrollIntoViewOptions: false });
    }
    while (depth() < stack.length) {
      const { href, state } = history.location;
      push(href, { ...state, layer: depth() + 1 }, ours);
      history.flush();
    }
  };
  changed = () => {
    if (!settling) settling = window.setTimeout(settle, 0);
  };

  /** Back came down to `kept` of them: the rest close, the top one first. */
  const comeDown = (kept: number, samePage: boolean) => {
    while (stack.length > kept) {
      const top = stack.at(-1);
      if (top?.busy()) {
        // Its entry is still there, a step forward.
        if (samePage) setOff(stack.length - kept);
        top.refuse();
        return;
      }
      stack.pop()?.close(swiped);
    }
  };

  history.subscribe(({ action }) => {
    const before = at;
    at = where();
    // The page was left: its dialogs fade out with it, as anywhere.
    if (at.path !== before.path) {
      const { path, layers } = behind;
      behind = { path: before.path, layers: stack.splice(0) };
      if (path === at.path) stack.push(...layers);
    }
    if (action.type === "PUSH" || action.type === "REPLACE") {
      if (at.depth !== stack.length) changed();
      return;
    }
    const own = moving !== 0;
    window.clearTimeout(moving);
    moving = 0;
    // On a panel's entry, or a page gone to from it, the one it is meant for
    // is still further back; below that one, it is no longer wanted.
    if (carry && at.page < carry.page) carry = null;
    if (
      carry?.page === at.page &&
      (at.above === 0 || at.depth < before.depth)
    ) {
      const { state: here } = history.location;
      const { href, state = here } = carry;
      const { layer, under } = here;
      if (at.above === 0) carry = null;
      rewrite(href, { ...state, layer, under });
    }
    // A step of the site's own closes nothing: a dialog open now stays, one
    // opened while it was on its way too, and gets its entry again.
    if (!own) comeDown(at.depth, at.page === before.page);
    if (!moving) arrive();
  });

  // The next page takes the dialog's entry, so back from it finds the page
  // without the dialog, and no entry is left in between.
  history.push = (href, state, options) => {
    const again = () => history.push(href, state, options);
    if (moving) {
      waiting.push(again);
      return;
    }
    const { page, depth: under, above } = where();
    // A panel (登录, asked by 赞 in a 需求) covers the dialogs, which stay
    // open: its entry goes over theirs, so back closes it first.
    if (under > 0 && (state?.panel || state?.omnibox)) {
      const own = { layer: under, under, overlayBase: index() };
      push(href, { ...bare(state), ...own }, options);
      return;
    }
    const over = carry?.page === page ? above : above - 1;
    if (over > 0) {
      waiting.unshift(again);
      setOff(-over);
    } else (above > 0 ? replace : push)(href, bare(state), options);
  };
  history.replace = (href, state, options) => {
    const again = () => history.replace(href, state, options);
    const { path, page, depth: layer, above } = where();
    const stays = pathOf(href) === path;
    if (moving) {
      // Meant for this page (what is typed in its search box): not written
      // over the one it was left for.
      waiting.push(() => {
        if (!stays || where().path === path) again();
      });
    } else if (above > 0 && !stays) {
      // Another page in this one's place: its own entry, not the dialog's.
      waiting.unshift(again);
      setOff(-above);
    } else if (layer > 0 && stays) {
      const { under } = history.location.state;
      // On a panel over the dialogs it is their page that writes (a 需求
      // closed under 登录), and that page is under them.
      carry =
        above > 0
          ? { page, href, state: bare(state) }
          : { page: page - layer - 1, href, state: carry?.state };
      replace(href, { ...bare(state), layer, under }, options);
    } else replace(href, bare(state), options);
  };

  /** To an entry by its index: where it was asked from may be gone. */
  const travel = (
    to: number,
    way: number,
    options?: Parameters<typeof go>[1],
  ) => {
    if (moving) {
      waiting.push(() => travel(to, way, options));
      return;
    }
    const steps = to - index();
    if (steps * way > 0) setOff(steps, options);
  };
  const plainly = () =>
    !moving && depth() === 0 && stack.length === 0 && !onPhoneNow();
  history.go = (steps, options) =>
    plainly() || steps === 0
      ? go(steps, options)
      : travel(index() + steps, steps, options);
  // From the page's own entry: a 红包's panel or a list's row closes with
  // the dialogs over it.
  history.back = (options) =>
    plainly() ? back(options) : travel(where().page - 1, -1, options);
  history.forward = (options) =>
    plainly() ? forward(options) : travel(index() + 1, 1, options);

  // Loaded again. A #… in the address is scrolled to as on any arrival, and
  // a dialog that was open is not: from its entry down to the page's.
  const { href, state } = history.location;
  if (state.__hashScrollIntoViewOptions === false)
    replace(href, { ...state, __hashScrollIntoViewOptions: true }, ours);
  // Nor is a panel that was over dialogs, which goes first: back from LINUX
  // DO's 登录, the 需求 it covered is there alone, opened by its address.
  if (state.under) setOff(-at.above - 1);
  else if (at.depth > 0) {
    carry = { page: at.page, href, state: bare(history.location.state) };
    changed();
  }
}

/**
 * A page dialog's part in it, while it is open: on a phone its own entry,
 * and what back does to it. Anywhere else, nothing.
 */
export function useBackLayer(
  open: boolean,
  layer: {
    busy: boolean;
    onBack: (swiped: boolean) => void;
    refuse: () => void;
  },
) {
  const latest = useRef(layer);
  latest.current = layer;
  useEffect(() => {
    if (!open || !onPhoneNow()) return;
    const entry: Layer = {
      busy: () => latest.current.busy,
      close: (swiped) => latest.current.onBack(swiped),
      refuse: () => latest.current.refuse(),
    };
    stack.push(entry);
    changed();
    return () => {
      for (const list of [stack, behind.layers]) {
        const place = list.indexOf(entry);
        if (place >= 0) list.splice(place, 1);
      }
      changed();
    };
  }, [open]);
}
