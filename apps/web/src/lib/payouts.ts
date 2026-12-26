import type {
  ActivityPayoutSummary,
  MerchantList,
  RosterPlace,
} from "@hb/contracts";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { readResponse } from "./activities";
import { liveMovedAtom } from "./live-state";
import { merchantKeys, useMerchantIdentity } from "./merchants";

// 发放情况 on the sender's own 红包 page (docs/redesign/05-hongbao.md §3):
// what is out, what is not. It reads every payout of the 红包, so it is read
// as the page opens and after a change it heard of, never on a timer.

/** After a change, read again at most this often. */
const PAYOUT_FOLLOW_MS = 15_000;

/**
 * The sender's payout summary of one 红包. Read again once the live channel
 * says their part moved (a payment did), or `changed` does (somebody took
 * part, it ended), PAYOUT_FOLLOW_MS after the last read at the earliest.
 * null while it is first read; undefined when it could not be, or is not
 * asked for.
 */
export function usePayoutSummary(
  userId: string,
  activityId: string,
  {
    enabled,
    changed,
  }: {
    /** Only the sender's, once somebody took part. */
    enabled: boolean;
    /** What else its numbers follow, as one text. */
    changed: string;
  },
) {
  const session = useMerchantIdentity(userId);
  const on = session.enabled && enabled;
  const query = useQuery({
    queryKey: ["merchant-private", session.identity, "payouts", activityId],
    enabled: on,
    queryFn: async ({ signal }) => {
      // A change heard while it reads may be missing from the answer.
      const from = Date.now();
      const summary = await session.read<ActivityPayoutSummary>(
        await fetch(
          `/api/me/activities/${encodeURIComponent(activityId)}/payout-summary`,
          { signal, cache: "no-store" },
        ),
      );
      return { summary, from };
    },
    retry: false,
  });
  const heard = useAtomValue(liveMovedAtom);
  const seen = useRef(changed);
  const [changedAt, setChangedAt] = useState(0);
  useEffect(() => {
    if (seen.current === changed) return;
    seen.current = changed;
    setChangedAt(Date.now());
  }, [changed]);
  const movedAt = Math.max(changedAt, heard?.id === activityId ? heard.at : 0);
  const { isFetching, refetch, dataUpdatedAt, errorUpdatedAt } = query;
  const readAt = Math.max(dataUpdatedAt, errorUpdatedAt);
  // A read that failed is not tried again until something moves.
  const from =
    errorUpdatedAt > dataUpdatedAt ? errorUpdatedAt : (query.data?.from ?? 0);
  useEffect(() => {
    if (!on || isFetching || readAt === 0 || movedAt <= from) return;
    const timer = window.setTimeout(
      () => void refetch({ cancelRefetch: false }),
      Math.max(0, readAt + PAYOUT_FOLLOW_MS - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [on, isFetching, readAt, movedAt, from, refetch]);
  if (!on) return undefined;
  return query.data?.summary ?? (query.isError ? undefined : null);
}

/**
 * The viewer's own place in the 名单 (05 §7), while their row is not in
 * what was read of it: once as it opens, and once more when it is drawn.
 */
export function useRosterPlace(
  userId: string,
  activityId: string,
  { enabled, stage }: { enabled: boolean; stage: string },
) {
  return (
    useQuery({
      queryKey: ["activity-place", activityId, userId, stage],
      enabled,
      queryFn: async ({ signal }) =>
        readResponse<RosterPlace>(
          await fetch(
            `/api/activities/${encodeURIComponent(activityId)}/place`,
            { signal, cache: "no-store" },
          ),
        ),
      // Claims only ever come after theirs, and a drawn 名单 does not change.
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }).data ?? null
  );
}

/**
 * The merchant a running 红包 pays from, when Credit no longer takes its
 * key; null while it does, or nobody knows. The account's own list, read as
 * the page opens (商户's page reads it on, this one does not).
 */
export function useRefusedMerchant(
  userId: string,
  merchantId: string | undefined,
) {
  const session = useMerchantIdentity(userId);
  const { data } = useQuery({
    queryKey: [...merchantKeys.mine(session.identity), "list", null],
    enabled: session.enabled && merchantId !== undefined,
    queryFn: async ({ signal }) =>
      session.read<MerchantList>(
        await fetch("/api/me/merchants", { signal, cache: "no-store" }),
      ),
    retry: false,
  });
  const merchant = data?.items.find((item) => item.id === merchantId);
  return merchant?.credentialVerification.status === "rejected"
    ? merchant
    : null;
}
