import type { AdminDays } from "@hb/contracts";
import { useQuery } from "@tanstack/react-query";
import { adminKey, readAdmin, useAdminIdentity } from "./admin";

/** As often as the server works today out again (admin/days.ts). */
const FRESH_MS = 5 * 60_000;

/**
 * 概览's 今天 and its 30 days (redesign/07 §10): read with the page, on 刷新
 * and every five minutes while it is looked at, apart from the 30 s poll.
 */
export function useAdminDays() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "days"),
    queryFn: ({ signal }) => readAdmin<AdminDays>("days", {}, signal),
    retry: false,
    staleTime: FRESH_MS,
    refetchInterval: FRESH_MS,
    refetchIntervalInBackground: false,
  });
}
