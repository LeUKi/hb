import { useRouter, useRouterState } from "@tanstack/react-router";
import { useRef, useState } from "react";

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
  /** Whether the entry it stands on was pushed by `open`. */
  const pushed = () =>
    (
      router.history.location.state as unknown as
        | Record<string, unknown>
        | undefined
    )?.[`step:${key}`] === true;
  const write = (next: string | null, push: boolean, step = push) => {
    if (left()) return;
    const url = new URL(window.location.href);
    if (next === null) url.searchParams.delete(key);
    else url.searchParams.set(key, next);
    const state = { ...router.history.location.state, [`step:${key}`]: step };
    if (push) router.history.push(`${url.pathname}${url.search}`, state);
    else router.history.replace(`${url.pathname}${url.search}`, state);
  };
  return {
    value,
    open: (next: string) => write(next, true),
    /** Chosen without a step (a list's selection): Back leaves the page. */
    choose: (next: string | null) => write(next, false),
    /** Another in place of the one open: `close` still closes them both. */
    move: (next: string) => write(next, false, pushed()),
    close: () => {
      if (left()) return;
      if (pushed()) router.history.back();
      else write(null, false);
    },
  };
}
