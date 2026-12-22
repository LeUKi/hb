import type { BuySharePackInput, ShareQuota } from "@hb/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { readResponse } from "./activities";
import { balanceKeys } from "./balance";
import { useMerchantIdentity } from "./merchants";
import { useIdentity } from "./session";

// 发放份数额度 (docs/send-quota-design.md): reading one's own and buying 额度包;
// what is made of it is in share-quota-plan.ts. Its routes are outside the
// typed chain, read with plain fetch as 加注's are.

const path = "/api/me/share-quota";
const quotaKey = (identity: string) =>
  ["merchant-private", identity, "share-quota"] as const;

/** Undefined while it is read, or when nothing limits them. */
export function useShareQuota(userId: string, enabled = true) {
  const session = useMerchantIdentity(userId);
  const query = useQuery({
    queryKey: quotaKey(session.identity),
    enabled: session.enabled && enabled,
    queryFn: async ({ signal }) =>
      session.read<{ quota: ShareQuota }>(
        await fetch(path, {
          signal,
          cache: "no-store",
          credentials: "same-origin",
        }),
      ),
    retry: false,
    // Read as a form, a dialog or 账号资料 opens, and after what changes it.
    staleTime: 0,
  });
  const quota = query.data?.quota;
  return quota?.limited ? quota : undefined;
}

/** Asked again once a 红包 opened, was timed or refused, or a 加注 went. */
export function useRereadShareQuota(userId: string) {
  const { identity } = useMerchantIdentity(userId);
  const queryClient = useQueryClient();
  return () =>
    void queryClient.invalidateQueries({ queryKey: quotaKey(identity) });
}

export function useBuySharePack(userId: string) {
  const session = useMerchantIdentity(userId);
  const { csrfToken } = useIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: BuySharePackInput) =>
      readResponse<{ quota: ShareQuota }>(
        await fetch(`${path}/packs`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken ?? "",
          },
          body: JSON.stringify(input),
          cache: "no-store",
        }),
      ),
    onSuccess: async (answer) => {
      const queryKey = quotaKey(session.identity);
      // A read already on its way must not put the older one back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, answer);
      void queryClient.invalidateQueries({
        queryKey: balanceKeys.all(session.identity),
      });
    },
    // The price may have moved, or it was bought after all: read again.
    onError: () => {
      void queryClient.invalidateQueries({
        queryKey: quotaKey(session.identity),
      });
      void queryClient.invalidateQueries({
        queryKey: balanceKeys.all(session.identity),
      });
    },
  });
}
