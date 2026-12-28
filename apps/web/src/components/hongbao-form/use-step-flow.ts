import { useLocation, useRouter } from "@tanstack/react-router";
import { useIsPresent } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { pageIndex } from "../../lib/back-layers";
import { steps } from "./steps";

declare module "@tanstack/history" {
  interface HistoryState {
    /** 发红包: the step shown, 2–4 (absent: the first). */
    formStep?: number;
    /** 发红包: the history index of the first step's entry. */
    formStepBase?: number;
  }
}

/**
 * /new's steps as history entries: 下一步 pushes one, so back and forward
 * walk the steps (the leave guard only asks when the path changes, which
 * stepping never does). `openable` is the furthest step that may show:
 * every step before it is answered. The form lives in React state and
 * starts fresh with the page, so step entries a visit left behind (after a
 * reload, or back from the new 红包) are walked back on arrival.
 */
export function useLinearSteps(
  openable: number,
  enabled: boolean,
  /** How many steps this form takes (代码判定 may take five). */
  count: number = steps.length,
) {
  const router = useRouter();
  const inState = useLocation({
    select: (location) => location.state.formStep ?? 1,
  });
  const index = useLocation({
    select: (location) => location.state.__TSR_index,
  });
  const [reached, setReached] = useState(1);
  // Leaving (after a save), the page keeps the step it showed: the address
  // it reads is already the next page's, a render before the page itself
  // is told to go.
  const pathname = useLocation({ select: (location) => location.pathname });
  const [home] = useState(pathname);
  const present = useIsPresent() && pathname === home;
  const live = Math.max(1, Math.min(inState, reached, openable));
  const shown = useRef(live);
  if (present) shown.current = live;
  const current = shown.current;
  const active = enabled && present;

  // One history operation at a time (go is asynchronous; TanStack merges
  // operations sent in the same tick).
  const pending = useRef(false);
  const lastIndex = useRef(index);
  if (lastIndex.current !== index) {
    lastIndex.current = index;
    pending.current = false;
  }

  // A 判定器's page in the params step (docs/judge-wake-design.md §7.2) may
  // have put entries of its own in this same history: a walk then ends short
  // of its step, or one of those goes back instead and nothing arrives here.
  // Either way, a second later at most, its step is written where it stands.
  const bound = useRef<{ to: number; from: number; timer: number } | null>(
    null,
  );

  const strip = useCallback(() => {
    const { state } = router.history.location;
    const {
      __TSR_index,
      __TSR_key,
      key,
      formStep,
      formStepBase,
      panel,
      omnibox,
      omniScope,
      overlayBase,
      ...rest
    } = state;
    return { state, rest };
  }, [router]);

  /** Write step `to` into the entry shown. */
  const write = useCallback(
    (to: number) => {
      const { state, rest } = strip();
      const { href } = router.history.location;
      router.history.replace(
        href,
        to > 1
          ? { ...rest, formStep: to, formStepBase: state.formStepBase }
          : rest,
      );
    },
    [router, strip],
  );

  /** The walk is over: at its step, whatever entry it came to. */
  const settle = useCallback(() => {
    if (!bound.current) return;
    const { to, timer } = bound.current;
    window.clearTimeout(timer);
    bound.current = null;
    pending.current = false;
    const { pathname, state } = router.history.location;
    if (pathname === home && (state.formStep ?? 1) !== to) write(to);
  }, [router, home, write]);

  const travel = useCallback(
    (steps: number, to: number) => {
      pending.current = true;
      bound.current = {
        to,
        from: router.history.location.state.__TSR_index,
        timer: window.setTimeout(settle, 1000),
      };
      router.history.go(steps);
    },
    [router, settle],
  );
  useEffect(() => {
    if (bound.current && bound.current.from !== index) settle();
  }, [index, settle]);
  useEffect(() => () => window.clearTimeout(bound.current?.timer), []);

  /** Show step `to` by walking the history there, or by rewriting it. */
  const walk = useCallback(
    (to: number) => {
      const { state } = strip();
      const at = state.formStep ?? 1;
      if (to === at || pending.current) return;
      const base = state.formStepBase;
      if (base !== undefined && pageIndex(state) - base === at - 1)
        travel(to - at - (state.layer ?? 0), to);
      else write(to);
    },
    [strip, travel, write],
  );

  // Arrival: a fresh form starts at the first step.
  const arrived = useRef(false);
  useEffect(() => {
    if (!active || arrived.current) return;
    arrived.current = true;
    const { state } = router.history.location;
    if ((state.formStep ?? 1) > 1 || state.panel === "settings") {
      const base = state.formStepBase;
      if (base !== undefined && state.__TSR_index > base)
        travel(base - state.__TSR_index, 1);
      else write(1);
    }
  }, [active, router, travel, write]);

  // A step that can no longer show (an earlier answer was undone, then
  // forward was pressed) walks the history back to what is shown.
  useEffect(() => {
    if (!active || !arrived.current || pending.current) return;
    if (inState !== current) walk(current);
  });

  /** 下一步 (the caller checked the step). */
  const next = useCallback(() => {
    if (pending.current) return;
    const { state, rest } = strip();
    const at = state.formStep ?? 1;
    if (at >= count) return;
    setReached((value) => Math.max(value, at + 1));
    const { href } = router.history.location;
    router.history.push(href, {
      ...rest,
      formStep: at + 1,
      formStepBase: state.formStepBase ?? pageIndex(state),
    });
  }, [router, strip, count]);

  return {
    current,
    next,
    /** Back to an earlier step: its strip was pressed. */
    back: useCallback(
      (to: number) => {
        if (to < current) walk(to);
      },
      [current, walk],
    ),
    /** An answer changed what follows (another 玩法): answer it again. */
    restart: useCallback(() => setReached(1), []),
  };
}
