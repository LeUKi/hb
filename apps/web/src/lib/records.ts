import type {
  ActivityHistoryFilters,
  ActivityList,
  ActivityStatusCounts,
  DiscoveryList,
  ParticipationList,
} from "@hb/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "../api";
import {
  activityKeys,
  historyListRefreshOptions,
  listPoll,
  readResponse,
} from "./activities";
import { claimKeys } from "./claims";

export * from "./record-shapes";

// The lists of 红包 outside a 红包 page — the 红包广场 and the account's own
// 红包记录 — as the pages draw them: production's list rows mapped onto the
// 红包 page's shapes (lib/hongbao.ts), read 20 at a time.

/** 即将开放: timed drafts, nearest first (scheduled-opening §7). */
export type SquareFilter = "upcoming" | "active" | "ended" | "all";

/**
 * The 红包广场, newest first, 20 at a time; `live` polls (the shown list),
 * while it is one batch long (listPoll).
 */
export function useSquarePages(
  status: SquareFilter,
  userId: string | null,
  live: boolean,
) {
  return useInfiniteQuery({
    queryKey: ["discovery", userId, status, "all", "pages"],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      readResponse<DiscoveryList>(
        await api.api.discovery.activities.$get(
          {
            query: {
              status,
              type: "all",
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
          { init: { signal, cache: "no-store" } },
        ),
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
    refetchInterval: listPoll(live ? 15_000 : false),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });
}

export type SentFilter = "all" | "active" | "draft" | "finished";

/**
 * What this account sent, newest first; every page carries the counts.
 * `live`: it polls — the tab on screen; /me reads it only as it opens.
 */
export function useSentPages(
  userId: string,
  status: SentFilter,
  live: boolean,
  /** Part of a name, or a link (the page's search). */
  q = "",
) {
  return useInfiniteQuery({
    queryKey: [...activityKeys.mine(userId), "pages", status, q],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const query: ActivityHistoryFilters & { cursor?: string } = {
        type: "all",
        status,
        ...(q ? { q } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      return readResponse<ActivityList>(
        await fetch(
          `/api/me/activities?${new URLSearchParams(query as Record<string, string>).toString()}`,
          { signal, cache: "no-store" },
        ),
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
    // Another filter's rows stay, dimmed, until this one's are in — the
    // same account's only (07 §1).
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === userId ? previous : undefined,
    ...historyListRefreshOptions(live),
  });
}

/** `waiting`: the rewards still on their way (还没到账). */
export type JoinedFilter = "all" | "active" | "finished" | "waiting";

/**
 * What this account took part in, newest first; every page carries the
 * counts. `live`: the tab on screen, which polls.
 */
export function useJoinedPages(
  userId: string,
  filter: JoinedFilter,
  live: boolean,
  /** Part of a name, a 红包作者's too, or a link (the page's search). */
  q = "",
) {
  return useInfiniteQuery({
    queryKey: [...claimKeys.participations(userId), "pages", filter, q],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      readResponse<ParticipationList>(
        await fetch(
          `/api/me/participations?${new URLSearchParams({
            type: "all",
            // Only for who asks: this page knows their rows (contracts).
            played: "1",
            status: filter === "waiting" ? "all" : filter,
            ...(filter === "waiting" ? { payout: "waiting" } : {}),
            ...(q ? { q } : {}),
            ...(pageParam ? { cursor: pageParam } : {}),
          }).toString()}`,
          { signal, cache: "no-store" },
        ),
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
    // As useSentPages: another filter's rows stay, dimmed, meanwhile.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === userId ? previous : undefined,
    ...historyListRefreshOptions(live),
  });
}

/** Either list's counts, as its filter shows them: 已结束 is 已归档 too (07 §3). */
export function listCounts(counts: ActivityStatusCounts | undefined) {
  return {
    all: counts?.all ?? 0,
    active: counts?.active ?? 0,
    draft: counts?.draft ?? 0,
    finished: (counts?.ended ?? 0) + (counts?.archived ?? 0),
  };
}
