// 三方积分 in 网站管理 (docs/third-party-points-design.md §7): what only the
// 站长 reads, beside lib/points.ts (which the issuer's pages share).
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { readAdmin } from "./admin";
import { sessionQueryKey } from "./auth";
import { type PayoutRecord, pointsKeys, type RecordsScope } from "./points";

/**
 * 近 7 天没发出, 20 at a time: what the issuer refused, and what waits for
 * the recipient's account. Told apart from 要处理的 because nothing can be
 * done about them here.
 */
export function useUnsentPayouts(id: string) {
  return useInfiniteQuery({
    queryKey: [...pointsKeys.records("admin", id), "unsent"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readAdmin<{ items: PayoutRecord[]; next: string | null }>(
        `points/${encodeURIComponent(id)}/records`,
        { kind: "unsent", before: pageParam ?? undefined },
        signal,
      ),
    getNextPageParam: (last) => last.next,
    enabled: id !== "",
  });
}

/**
 * Which 三方积分 a 红包 pays with: /admin/points?hongbao= goes on to that
 * system's 发放记录 (红包详情 knows the 红包, not always its system).
 */
export function usePointsSystemOfHongbao(activityId: string) {
  return useQuery({
    queryKey: [...pointsKeys.admin, "hongbao", activityId],
    queryFn: ({ signal }) =>
      readAdmin<{ systemId: string }>(
        `points/hongbao/${encodeURIComponent(activityId)}`,
        {},
        signal,
      ),
    enabled: activityId !== "",
    // A 红包 keeps the system it was opened with.
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/**
 * 刷新 on 发放记录: reads again whatever of it is on screen (the sums, and
 * the list of the tab shown), and says whether all of it came.
 */
export function useReloadRecords(scope: RecordsScope, id: string) {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    const shown = {
      queryKey: pointsKeys.records(scope, id),
      type: "active",
    } as const;
    await queryClient.refetchQueries(shown);
    return queryClient
      .getQueryCache()
      .findAll(shown)
      .every((query) => query.state.status !== "error");
  }, [queryClient, scope, id]);
}

/** A payout the 站长 has just asked about again, or settled. */
export type SettledPayout = {
  /** As last read. */
  payout: PayoutRecord;
  /** Its place in 要处理的, where it stays; null when settled elsewhere. */
  index: number | null;
  /**
   * `asking`: the issuer is being asked. `waiting`: no answer after the
   * last read here, it is in the queue. `answered`: 再查一次 has its result.
   * `marked`: 标为发放失败.
   */
  state: "asking" | "waiting" | "answered" | "marked";
};

/** After 再查一次, its payout is read again this long after the last look. */
const LOOKS_MS = [3_000, 5_000, 12_000];

/**
 * What became of the payouts settled on this page. 再查一次 only puts one
 * in the queue, and with that it is no longer 结果不明 and leaves the list:
 * without this, nobody would see what was found. So it stays in its place
 * and is read again three times at most (3, 8 and 20 s after; one row by
 * its 单号), until the issuer's answer is in.
 */
export function useSettledPayouts(systemId: string) {
  const queryClient = useQueryClient();
  const [settled, setSettled] = useState<SettledPayout[]>([]);
  // The page gone, no more looks: neither the timers nor a read under way.
  const timers = useRef<Set<number> | null>(null);
  useEffect(() => {
    const all = new Set<number>();
    timers.current = all;
    return () => {
      timers.current = null;
      for (const timer of all) window.clearTimeout(timer);
    };
  }, []);
  const put = (next: SettledPayout) =>
    setSettled((current) => [
      ...current.filter((one) => one.payout.id !== next.payout.id),
      next,
    ]);
  const look = (one: SettledPayout, nth: number) => {
    const timer = window.setTimeout(async () => {
      timers.current?.delete(timer);
      const found = await readAdmin<{ items: PayoutRecord[] }>(
        `points/${encodeURIComponent(systemId)}/records`,
        { kind: "search", q: one.payout.outTradeNo },
        AbortSignal.timeout(10_000),
      ).then(
        ({ items }) => items.find((item) => item.id === one.payout.id),
        () => undefined,
      );
      if (!timers.current) return;
      const payout = found ?? one.payout;
      const over =
        found !== undefined &&
        found.status !== "pending" &&
        found.status !== "sending";
      const last = nth + 1 >= LOOKS_MS.length;
      put({
        payout,
        index: one.index,
        state: over ? "answered" : last ? "waiting" : "asking",
      });
      if (over) {
        // The sums, the other lists and the tab's number follow it.
        void queryClient.invalidateQueries({ queryKey: ["points"] });
        void queryClient.invalidateQueries({ queryKey: sessionQueryKey });
      } else if (!last) look({ ...one, payout }, nth + 1);
    }, LOOKS_MS[nth]);
    timers.current?.add(timer);
  };
  return {
    settled,
    /** 再查一次 went through. */
    asked: (payout: PayoutRecord, index: number | null) => {
      const one: SettledPayout = {
        payout: { ...payout, status: "pending", reason: "final_query" },
        index,
        state: "asking",
      };
      put(one);
      look(one, 0);
    },
    /** 标为发放失败 went through. */
    marked: (payout: PayoutRecord, index: number | null) =>
      put({
        payout: { ...payout, status: "failed", reason: "admin" },
        index,
        state: "marked",
      }),
    /** 刷新: the lists tell the rest; one still being asked stays. */
    clear: () =>
      setSettled((current) => current.filter((one) => one.state === "asking")),
  };
}

/**
 * One press at a time: a second click in the same moment comes before the
 * button is drawn busy, and would send it twice (the second answered 已经变了
 * over a first that went through). `done` lets go of it.
 */
export function useOnePress() {
  const pressed = useRef(false);
  return (send: (done: () => void) => void) => {
    if (pressed.current) return;
    pressed.current = true;
    send(() => {
      pressed.current = false;
    });
  };
}

/** 要处理的 with the payouts settled from it kept where they were. */
export function withSettled(items: PayoutRecord[], settled: SettledPayout[]) {
  const kept = settled.flatMap(({ payout, index }) =>
    index === null ? [] : [{ payout, index }],
  );
  const rows = items.filter(
    (item) => !kept.some((one) => one.payout.id === item.id),
  );
  for (const one of kept.sort((a, b) => a.index - b.index))
    rows.splice(Math.min(one.index, rows.length), 0, one.payout);
  return rows;
}
