import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { RosterRow } from "./hongbao";
import { paymentOpen } from "./live-state";
import {
  type RosterItem,
  type RosterKind,
  type RosterPage,
  readRosterPage,
} from "./roster-read";
import type { RosterTitle } from "./titles";

// The 名单: always public (06 §2), oldest first (06 §3), 20 at a time. The
// sender reads the same lists from their own endpoints, which add the 口令
// each person used and the payment of each claim.

export type { RosterKind };

/** One person's row, in list order (rank is the place in the list). */
function rowOf(
  item: RosterItem,
  rank: number,
  viewer: string | null,
): RosterRow {
  if ("claimant" in item)
    return {
      id: item.id,
      rank,
      name: item.claimant.displayName || item.claimant.username,
      username: item.claimant.username,
      avatarUrl: item.claimant.avatarUrl,
      you: viewer !== null && item.claimant.username === viewer,
      amount: item.amount,
      at: Date.parse(item.claimedAt),
      // In the public list's order: 手气王 / 手气亡, then 手速王; 自领的屑
      // on the sender's own share, which takes no other.
      titles: [
        ...(item.title ? [item.title] : []),
        ...(item.speedTitle ? [item.speedTitle] : []),
        ...(item.self ? (["self"] as const) : []),
      ],
      password: item.sourcePassword ?? null,
      payment: item.payment,
      ...(item.judge ? { judge: item.judge, attempt: item.judge.attempt } : {}),
      ...(item.token ? { token: true as const } : {}),
    };
  if ("participant" in item)
    return {
      id: item.id,
      rank,
      name: item.participant.displayName || item.participant.username,
      username: item.participant.username,
      avatarUrl: item.participant.avatarUrl,
      you: viewer !== null && item.participant.username === viewer,
      amount: null,
      at: Date.parse(item.registeredAt),
      titles: [],
      password: item.sourcePassword ?? null,
    };
  const titles: RosterTitle[] = [];
  if ("title" in item && item.title) titles.push(item.title);
  if ("speedTitle" in item && item.speedTitle) titles.push(item.speedTitle);
  if ("self" in item && item.self) titles.push("self");
  return {
    id: item.id,
    rank,
    name: item.displayName || item.username,
    username: item.username,
    avatarUrl: item.avatarUrl,
    you: viewer !== null && item.username === viewer,
    amount: "amount" in item ? (item.amount ?? null) : null,
    at: Date.parse("claimedAt" in item ? item.claimedAt : item.registeredAt),
    titles,
    ...("attempt" in item && item.attempt ? { attempt: item.attempt } : {}),
    ...("token" in item && item.token ? { token: true as const } : {}),
  };
}

/** One list of the roster: what has been read so far, and more to read. */
export function useRosterList(
  activityId: string,
  kind: RosterKind,
  options: {
    enabled: boolean;
    /** The viewer's username: their own row is marked "you". */
    viewer: string | null;
    /** The sender's own view (their user id). */
    author?: string | null;
    /**
     * How often to read it again, given whether a payment it shows is on
     * its way; false: not at all. Pushed changes read it again at once
     * (use-hongbao-data.ts).
     */
    poll: (paymentsOpen: boolean) => number | false;
  },
) {
  const author = options.author ?? null;
  const query = useInfiniteQuery({
    queryKey: author
      ? ["activity-roster", activityId, author, "author", kind]
      : ["activity-roster", activityId, "public", "public", kind],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }): Promise<RosterPage> =>
      readRosterPage({
        activityId,
        kind,
        cursor: pageParam,
        author: author !== null,
        signal,
      }),
    getNextPageParam: (last) => last.nextCursor,
    enabled: options.enabled,
    retry: false,
    refetchInterval: (query) =>
      options.poll(
        Boolean(
          query.state.data?.pages.some((page) =>
            page.items.some(
              (item) => "payment" in item && paymentOpen(item.payment),
            ),
          ),
        ),
      ),
  });
  // The same rows until another read or viewer: a long 名单 renders none anew.
  const pages = query.data?.pages;
  const { viewer } = options;
  const rows = useMemo(
    () =>
      (pages ?? [])
        .flatMap((page) => page.items)
        .map((item, index) => rowOf(item, index + 1, viewer)),
    [pages, viewer],
  );
  // 手气王 / 手气亡 of the whole 红包 come with the first page.
  return { query, rows, luck: pages?.[0]?.titles };
}
