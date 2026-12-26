import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { detailCoversNow } from "./window-info";

/**
 * A list's choice (页签, 筛选) kept in the address, so going back to the
 * page finds it as it was left (and a reload keeps it). Read once, when the
 * page mounts — a page that is leaving keeps its own — and written with a
 * replace on the same history entry, so it adds no step to Back.
 */
export function useSearchChoice<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
) {
  const router = useRouter();
  const [value, setValue] = useState<T>(() => {
    const raw = (router.state.location.search as Record<string, unknown>)[key];
    return allowed.find((item) => item === raw) ?? fallback;
  });
  const set = (next: T) => {
    setValue(next);
    // The router's, not the window's: that one follows a moment later, and
    // two choices made at once would lose the first.
    const url = new URL(router.history.location.href, window.location.origin);
    if (next === fallback) url.searchParams.delete(key);
    else url.searchParams.set(key, next);
    router.history.replace(
      `${url.pathname}${url.search}`,
      router.history.location.state,
    );
  };
  return [value, set] as const;
}

/** What is not in the address yet: a search box's words, till typing pauses. */
const unwritten = new Set<() => void>();

/**
 * `write` puts it there at once, when a step is about to leave the entry (a
 * row pressed right after typing): written later it would be on the step's
 * entry alone, and Back would find the list without its search.
 */
export function useWriteBeforeStep(write: () => void) {
  const latest = useRef(write);
  latest.current = write;
  useEffect(() => {
    const now = () => latest.current();
    unwritten.add(now);
    return () => {
      unwritten.delete(now);
    };
  }, []);
}

/**
 * A place inside a page kept in the address as a step of its own (a 红包
 * opened from a list, 三方积分's chosen row): read live, so Back and
 * Forward move it; `open` pushes a history entry and `close` goes back
 * when that entry was pushed here (else replaces it away). A page on its way
 * out keeps the one it had: the address moves first, and the next page's
 * (another list's row) would be read here and not found. Nor does it write
 * there any more: something it was still reading would name its row in the
 * next page's address.
 */
export function useSearchStep(key: string) {
  const router = useRouter();
  const [path] = useState(() => router.state.location.pathname);
  /** Undefined once another page's address is shown. */
  const now = useRouterState({
    select: ({ location }) => {
      if (location.pathname !== path) return undefined;
      const raw = (location.search as Record<string, unknown>)[key];
      return typeof raw === "string" && raw ? raw : null;
    },
  });
  const last = useRef(now ?? null);
  if (now !== undefined) last.current = now;
  const value = last.current;
  const left = () => router.history.location.pathname !== path;
  /** Whether the entry shown was pushed here, so closing goes back. */
  const stepped = () =>
    (
      router.history.location.state as unknown as
        | Record<string, unknown>
        | undefined
    )?.[`step:${key}`] === true;
  const write = (next: string | null, push: boolean, step = push) => {
    if (left()) return;
    if (push) {
      for (const now of unwritten) now();
      router.history.flush();
    }
    const url = new URL(window.location.href);
    if (next === null) url.searchParams.delete(key);
    else url.searchParams.set(key, next);
    const state = { ...router.history.location.state, [`step:${key}`]: step };
    if (push) router.history.push(`${url.pathname}${url.search}`, state);
    else router.history.replace(`${url.pathname}${url.search}`, state);
  };
  const close = () => {
    if (left()) return;
    if (stepped()) router.history.back();
    else write(null, false);
  };
  return {
    value,
    open: (next: string) => write(next, true),
    /** Chosen without a step (a pane beside the list): Back leaves the page. */
    choose: (next: string | null) => write(next, false),
    /** Another in place of the one open: `close` still closes them both. */
    move: (next: string) => write(next, false, stepped()),
    /**
     * A list's row. Where its detail covers the list on a phone, opening one
     * is a step, and Back closes it. Elsewhere it adds none.
     */
    select: (next: string | null) => {
      if (next === null) return close();
      // As the address has it now: a second press comes before the page has
      // drawn the first.
      const { search } = router.history.location;
      if (!new URLSearchParams(search).get(key) && detailCoversNow())
        write(next, true);
      // Another row takes this one's place, and its step.
      else write(next, false, stepped());
    },
    close,
  };
}
