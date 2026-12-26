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

function useQuotaOptions(userId: string) {
  const session = useMerchantIdentity(userId);
  return {
    enabled: session.enabled,
    options: {
      queryKey: quotaKey(session.identity),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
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
    },
  };
}

/** Its numbers; undefined when nothing limits them. */
export const limitedOf = (answer: { quota: ShareQuota } | undefined) =>
  answer?.quota.limited ? answer.quota : undefined;

/** The read itself, for 账号资料, which waits a moment for it. */
export function useShareQuotaRead(userId: string, enabled = true) {
  const { enabled: signedIn, options } = useQuotaOptions(userId);
  return useQuery({
    ...options,
    enabled: signedIn && enabled,
    // Back from another tab, where a 红包 may have ended or been opened.
    refetchOnWindowFocus: true,
  });
}

/** Undefined while it is read, or when nothing limits them. */
export function useShareQuota(userId: string, enabled = true) {
  return limitedOf(useShareQuotaRead(userId, enabled).data);
}

/** How long a press waits for it: past this, the server says. */
const FRESH_WITHIN_MS = 4_000;

/**
 * As it is now, before something is refused over what was read earlier;
 * undefined too when it cannot be read, or not soon: the server says then.
 */
export function useFreshShareQuota(userId: string) {
  const { options } = useQuotaOptions(userId);
  const queryClient = useQueryClient();
  return async () => {
    try {
      return limitedOf(
        await Promise.race([
          // Offline it fails right away, rather than wait for the network
          // and go on by itself then.
          queryClient.fetchQuery({ ...options, networkMode: "always" }),
          new Promise<undefined>((resolve) =>
            setTimeout(resolve, FRESH_WITHIN_MS),
          ),
        ]),
      );
    } catch {
      return undefined;
    }
  };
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
    // Whoever pays, whatever account the page is on by the time it answers.
    onMutate: () => ({ identity: session.identity }),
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
    onSuccess: async (answer, _input, { identity }) => {
      if (!session.isCurrentIdentity(identity)) return;
      const queryKey = quotaKey(identity);
      // A read already on its way must not put the older one back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, answer);
      void queryClient.invalidateQueries({
        queryKey: balanceKeys.all(identity),
      });
    },
    // It may have changed, or been bought after all: read again.
    onError: (_failure, _input, context) => {
      if (!context || !session.isCurrentIdentity(context.identity)) return;
      const { identity } = context;
      void queryClient.invalidateQueries({ queryKey: quotaKey(identity) });
      void queryClient.invalidateQueries({
        queryKey: balanceKeys.all(identity),
      });
    },
  });
}
