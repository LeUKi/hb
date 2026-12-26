import { useCallback, useEffect, useRef, useState } from "react";
import type { MiniSdk } from "./sdk";

// 最近输入 in the 社区 (docs/mini-app-design.md §12): the 口令 one tried here,
// newest first, in the 社区's own storage for this app in this browser, each
// 社区 account apart. Never sent anywhere. Where that storage does not
// answer, there are none.

export type RecentPassword = {
  password: string;
  status: "matched" | "unmatched" | "unconfirmed";
};

const KEPT = 10;
const statuses = ["matched", "unmatched", "unconfirmed"];

export function readRecent(text: string | null): RecentPassword[] {
  try {
    const list: unknown = JSON.parse(text ?? "[]");
    if (!Array.isArray(list)) return [];
    return list
      .filter(
        (entry): entry is RecentPassword =>
          typeof entry?.password === "string" &&
          statuses.includes(entry.status),
      )
      .slice(0, KEPT);
  } catch {
    return [];
  }
}

export const withRecent = (list: RecentPassword[], entry: RecentPassword) =>
  [entry, ...list.filter((kept) => kept.password !== entry.password)].slice(
    0,
    KEPT,
  );

/**
 * Other copies of the app (each 红包 in a topic is one) keep the same list:
 * a change goes on what is stored now, never on what this copy last read.
 */
export function useRecentPasswords(sdk: MiniSdk, forumId: number | null) {
  const [entries, setEntries] = useState<RecentPassword[]>([]);
  const key = forumId === null ? null : `recent-passwords-${forumId}`;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** One after another; the storage not answering changes nothing. */
  const inTurn = useCallback(
    (
      work: (
        storage: NonNullable<MiniSdk["localStorage"]>,
        key: string,
      ) => Promise<RecentPassword[]>,
    ) => {
      const storage = sdk.localStorage;
      if (!key || !storage) return;
      queue.current = queue.current
        .then(() => work(storage, key))
        .then(setEntries)
        .catch(() => {});
    },
    [sdk, key],
  );
  const refresh = useCallback(
    () =>
      inTurn(async (storage, key) => readRecent(await storage.getItem(key))),
    [inTurn],
  );
  useEffect(refresh, [refresh]);
  const add = useCallback(
    (entry: RecentPassword) => {
      setEntries((list) => withRecent(list, entry));
      inTurn(async (storage, key) => {
        const next = withRecent(readRecent(await storage.getItem(key)), entry);
        await storage.setItem(key, JSON.stringify(next));
        return next;
      });
    },
    [inTurn],
  );
  const clear = useCallback(() => {
    setEntries([]);
    inTurn(async (storage, key) => {
      await storage.removeItem(key);
      return [];
    });
  }, [inTurn]);
  return { entries, add, clear, refresh };
}
