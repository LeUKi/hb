import type {
  ActivityRaise,
  MyRaise,
  PublicActivity,
  RaiseEntry,
  RaiseInput,
} from "@hb/contracts";
import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { atom, useSetAtom, useStore } from "jotai";
import { useEffect, useRef } from "react";
import {
  activityKeys,
  nextPublicActivityReadGeneration,
  type PublicActivityDetail,
  readResponse,
} from "./activities";
import { balanceKeys } from "./balance";
import { liveActivityAtom, liveRaisesAtom } from "./live-state";
import { useMerchantIdentity } from "./merchants";
import { useIdentity } from "./session";
import { minorOf, shownAmount } from "./units";

// 加注 (docs/raise-design.md): reading and adding them, and how each place
// says one. Its routes are outside the typed chain, read with plain fetch as
// 验证 LINUX DO Credit 账户's are. The 社区 mini app has none of this
// (scripts/test/mini-imports.test.ts).

type RaisePage = { items: RaiseEntry[]; nextCursor: string | null };
type MyRaisePage = { items: MyRaise[]; nextCursor: string | null };

/**
 * The 红包 whose 加注 window is open: its page draws it, and it is opened
 * from the cover, the 加注名单 and the 附带网页's title bar (§3.1).
 */
export const raiseOpenAtom = atom<string | null>(null);

export const raiseKeys = {
  /** `author`: its sender's own read, which has a 模糊 红包's numbers. */
  list: (activityId: string, author: string | null) =>
    ["activity-raises", activityId, author] as const,
  /** Under 红包记录's reads: what marks those stale marks it too. */
  mine: (userId: string) => ["history-private", userId, "raises"] as const,
};

async function get<T>(
  path: string,
  cursor: string | null,
  signal: AbortSignal,
) {
  return readResponse<T>(
    await fetch(
      `/api/${path}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
      { signal, cache: "no-store", credentials: "same-origin" },
    ),
  );
}

/**
 * 加注名单, oldest first, twenty a page. A pushed one joins the end once all
 * of it is in (appendRaises). One not pushed here (a guest, a dropped line)
 * shows in `count` only: read again once for it.
 */
export function useRaiseList(
  activityId: string,
  author: string | null,
  count: number,
) {
  const query = useInfiniteQuery({
    queryKey: raiseKeys.list(activityId, author),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      get<RaisePage>(
        `activities/${encodeURIComponent(activityId)}/raises`,
        pageParam,
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
  const { data, hasNextPage, isFetching, refetch } = query;
  const loaded =
    data?.pages.reduce((sum, page) => sum + page.items.length, 0) ?? null;
  const asked = useRef(0);
  useEffect(() => {
    if (
      loaded === null ||
      hasNextPage ||
      isFetching ||
      loaded >= count ||
      asked.current >= count
    )
      return;
    asked.current = count;
    void refetch();
  }, [loaded, hasNextPage, isFetching, count, refetch]);
  return query;
}

/** 我加注的, newest first: it only changes by one's own 加注, so no polling. */
export function useMyRaises(userId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: raiseKeys.mine(userId),
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      get<MyRaisePage>("me/raises", pageParam, signal),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

/** New 加注 at the end of the lists already read to theirs. */
function appendRaises(
  client: QueryClient,
  activityId: string,
  raises: RaiseEntry[],
) {
  client.setQueriesData<InfiniteData<RaisePage, string | null>>(
    { queryKey: ["activity-raises", activityId] },
    (data) => {
      const last = data?.pages.at(-1);
      if (!data || !last || last.nextCursor !== null) return data;
      const known = new Set(
        data.pages.flatMap((page) => page.items.map((item) => item.id)),
      );
      const added = raises.filter((item) => !known.has(item.id));
      if (added.length === 0) return data;
      return {
        ...data,
        pages: [
          ...data.pages.slice(0, -1),
          {
            ...last,
            items: [...last.items, ...added].sort((a, b) => a.seq - b.seq),
          },
        ],
      };
    },
  );
}

/**
 * New 加注 (pushed, or one's own) into the 加注名单 read here. A 模糊 红包's
 * come without numbers, which its sender's own reads have.
 */
export function takeRaises(
  client: QueryClient,
  userId: string,
  raises: RaiseEntry[],
  activity: PublicActivity,
) {
  if (activity.author.id !== userId || activity.quantity.mode !== "fuzzy")
    return appendRaises(client, activity.id, raises);
  void client.invalidateQueries({
    queryKey: raiseKeys.list(activity.id, userId),
  });
  void client.invalidateQueries({
    queryKey: activityKeys.detail(userId, activity.id),
    exact: true,
  });
}

/**
 * A 模糊 红包's numbers come with its sender's own read, which nobody's
 * claim pushes: read again once as the 加注弹窗 opens, as 🐟额可用 is.
 */
export function useOwnNumbers(
  activityId: string,
  userId: string,
  wanted: boolean,
) {
  const client = useQueryClient();
  useEffect(() => {
    if (wanted)
      void client.invalidateQueries({
        queryKey: activityKeys.detail(userId, activityId),
        exact: true,
      });
  }, [client, activityId, userId, wanted]);
}

/**
 * What the 小消息 says next. A 模糊 红包's push has no numbers, and its
 * sender's page has them from the answer to their own 加注: whichever comes
 * second, the numbers stay.
 */
export function raiseNews(
  current: { id: string; items: RaiseEntry[] } | null,
  id: string,
  raises: RaiseEntry[],
) {
  const told = current?.id === id ? current.items : [];
  return {
    id,
    items: raises.map((raise) =>
      raise.amount === undefined
        ? (told.find((item) => item.id === raise.id) ?? raise)
        : raise,
    ),
  };
}

/**
 * Adds one. Done: the page has the new numbers from the answer at once, and
 * 🐟额 and 红包记录 read theirs again. Turned down: the numbers may have
 * moved, so they are read before the failure is told; what it says under
 * the field is about what the field then shows.
 */
export function useRaise(activityId: string, author: boolean) {
  const { user, csrfToken } = useIdentity();
  const userId = user?.id ?? "";
  const { identity } = useMerchantIdentity(userId);
  const client = useQueryClient();
  const store = useStore();
  const setNews = useSetAtom(liveRaisesAtom);
  const publicKey = activityKeys.public(activityId, userId);
  const detailKey = activityKeys.detail(userId, activityId);
  return useMutation({
    mutationFn: async (input: RaiseInput) =>
      readResponse<{ raise: RaiseEntry; activity: PublicActivity }>(
        await fetch(
          `/api/activities/${encodeURIComponent(activityId)}/raises`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "X-CSRF-Token": csrfToken ?? "",
              "Content-Type": "application/json",
            },
            body: JSON.stringify(input),
          },
        ),
      ),
    onSuccess: async ({ raise, activity }) => {
      await client.cancelQueries({ queryKey: publicKey, exact: true });
      client.setQueryData<PublicActivityDetail>(publicKey, (previous) => ({
        activity,
        readAt: Date.now(),
        readGeneration: nextPublicActivityReadGeneration(
          previous?.readGeneration ?? 0,
        ),
      }));
      // On the live channel the push says it, to this page too; a 模糊
      // 红包's without the numbers, which its sender may see.
      const pushed = store.get(liveActivityAtom) === activityId;
      if (!pushed) takeRaises(client, userId, [raise], activity);
      if (!pushed || activity.quantity.mode === "fuzzy")
        setNews((current) => raiseNews(current, activityId, [raise]));
      void client.invalidateQueries({ queryKey: balanceKeys.all(identity) });
      void client.invalidateQueries({ queryKey: ["history-private", userId] });
      if (author)
        void client.invalidateQueries({ queryKey: activityKeys.mine(userId) });
    },
    onError: () =>
      Promise.all([
        client.refetchQueries({ queryKey: publicKey, exact: true }),
        client.refetchQueries({
          queryKey: balanceKeys.hongbao(identity),
          exact: true,
        }),
        ...(author
          ? [client.refetchQueries({ queryKey: detailKey, exact: true })]
          : []),
      ]),
  });
}

const ldc = (value: string | number) => shownAmount(value).text;

/** "含加注 30.00（3 人）"; a 模糊 红包's has no number. */
export function raisedText(raise: { amount?: string; people: number }) {
  return `含加注${raise.amount === undefined ? "" : ` ${ldc(raise.amount)}`}（${raise.people} 人）`;
}

/** On the cover's line for four seconds, the numbers in LDC (§3.4). */
export function raiseNewsText(items: RaiseEntry[], draw: boolean) {
  const [only] = items;
  if (!only) return "";
  if (items.length > 1) {
    const minors = items.map((item) =>
      item.amount === undefined ? null : minorOf(item.amount),
    );
    const total = minors.every((minor) => minor !== null)
      ? minors.reduce<number>((sum, minor) => sum + (minor ?? 0), 0)
      : null;
    return `刚刚有 ${items.length} 笔加注${total === null ? "" : `，共 ${ldc(total)} LDC`}`;
  }
  const name = only.user.name || only.user.username;
  if (only.amount === undefined) return `${name} 给这个红包加注了`;
  if (only.kind === "amount") return `${name} 加注 ${ldc(only.amount)} LDC`;
  return `${name} ${sharesText(only.shares ?? 0, draw)}，共 ${ldc(only.amount)} LDC`;
}

/** "加名额 2 份"; a draw's, "加中奖名额 2 个". */
function sharesText(shares: number, draw: boolean) {
  return draw ? `加中奖名额 ${shares} 个` : `加名额 ${shares} 份`;
}

/**
 * A row of 加注名单, its right end (§3.5): the list is all 加注, so an
 * amount is just its number; 名额 say how many.
 */
export function raiseRowText(item: RaiseEntry, draw: boolean) {
  if (item.amount === undefined)
    return item.kind === "amount" ? "加金额" : "加名额";
  if (item.kind === "shares")
    return `${item.shares ?? 0} ${draw ? "个中奖名额" : "份"}，共 ${ldc(item.amount)}`;
  return item.unit === undefined
    ? ldc(item.amount)
    : `每份加 ${ldc(item.unit)}，共 ${ldc(item.amount)}`;
}

/** A row of 我加注的: what it took from 🐟额, in 🐟 (§3.6). */
export function myRaiseText(item: MyRaise) {
  return item.kind === "amount"
    ? `加金额 ${ldc(item.amount)} 🐟`
    : `加名额 ${item.shares} 份，共 ${ldc(item.amount)} 🐟`;
}

/** 加注名单's title and the line under it (§3.5). */
export function raiseListWords(raise: ActivityRaise) {
  return {
    title: `加注名单 · ${raise.people} 人`,
    meta: `加注 ${raise.count} 笔${raise.amount === undefined ? "" : `，共 ${ldc(raise.amount)} LDC`}`,
  };
}
