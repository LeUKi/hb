import {
  hashKey,
  type QueryClient,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

/**
 * A query's data as another part of the app has read it, without becoming
 * one of its observers: nothing is fetched for it here, and the query keeps
 * the options of the components that do read it.
 */
export function useCachedQueryData<T>(
  key: readonly unknown[] | null,
): T | undefined {
  return useCached(key, (client, at) => client.getQueryData<T>(at));
}

/** The same query could not be read, and there is nothing of it to show. */
export function useCachedQueryFailed(key: readonly unknown[] | null) {
  return (
    useCached(key, (client, at) => {
      const state = client.getQueryState(at);
      return state?.status === "error" && state.data === undefined;
    }) ?? false
  );
}

function useCached<T>(
  key: readonly unknown[] | null,
  read: (client: QueryClient, key: readonly unknown[]) => T,
): T | undefined {
  const client = useQueryClient();
  const hash = key ? hashKey(key) : null;
  const subscribe = useCallback(
    (onChange: () => void) =>
      client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === hash) onChange();
      }),
    [client, hash],
  );
  return useSyncExternalStore(subscribe, () =>
    key ? read(client, key) : undefined,
  );
}
