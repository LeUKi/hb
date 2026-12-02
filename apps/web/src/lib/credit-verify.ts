import type {
  CreditVerifyStats,
  CreditVerifyView,
  StartCreditVerifyInput,
} from "@hb/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { readResponse } from "./activities";
import { useIdentity } from "./session";

// 验证 LINUX DO Credit 账户 (docs/ldc-verify-design.md): where the viewer
// stands, starting a try, and 网站管理's numbers. Its routes are outside the
// typed chain (api app.ts), read with plain fetch as 私信通知's are.

export const creditVerifyKeys = {
  view: (userId: string) => ["credit-verify", userId] as const,
  stats: ["credit-verify", "admin"] as const,
};

async function get<T>(path: string, signal?: AbortSignal) {
  return readResponse<T>(
    await fetch(`/api/${path}`, {
      signal,
      cache: "no-store",
      credentials: "same-origin",
    }),
  );
}

/**
 * Where the viewer stands. A try under way is read again every 3 s, as a
 * 转出 is, till it ends: only its own person looks at it. A wait for the
 * next try is read again once, as it ends.
 */
export function useCreditVerify(enabled = true) {
  const { user } = useIdentity();
  const queryClient = useQueryClient();
  const key = creditVerifyKeys.view(user?.id ?? "");
  const query = useQuery({
    queryKey: key,
    enabled: enabled && Boolean(user),
    queryFn: ({ signal }) =>
      get<{ verification: CreditVerifyView }>(
        "me/credit-verification",
        signal,
      ).then((read) => read.verification),
    refetchInterval: (current) =>
      current.state.data?.latest?.result === "sending" ? 3000 : false,
  });
  const retryAt = query.data?.retryAt ?? null;
  useEffect(() => {
    if (retryAt === null) return;
    const timer = window.setTimeout(
      () => void queryClient.invalidateQueries({ queryKey: key }),
      Math.max(0, retryAt - Date.now()) + 500,
    );
    return () => window.clearTimeout(timer);
  }, [retryAt, queryClient, key]);
  return query;
}

export function useStartCreditVerify() {
  const { user, csrfToken } = useIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: StartCreditVerifyInput) =>
      readResponse<{ verification: CreditVerifyView }>(
        await fetch("/api/me/credit-verification", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "X-CSRF-Token": csrfToken ?? "",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(input),
        }),
      ).then((read) => read.verification),
    onSuccess: (view) =>
      queryClient.setQueryData(creditVerifyKeys.view(user?.id ?? ""), view),
    // Refused (one under way, the day used up): read where it stands now.
    onError: () =>
      void queryClient.invalidateQueries({
        queryKey: creditVerifyKeys.view(user?.id ?? ""),
      }),
  });
}

/** 网站管理: how it went, and the 站长's 🐟额 left to pay with. */
export function useCreditVerifyStats() {
  return useQuery({
    queryKey: creditVerifyKeys.stats,
    queryFn: ({ signal }) =>
      get<{ stats: CreditVerifyStats }>(
        "admin/credit-verification",
        signal,
      ).then((read) => read.stats),
  });
}
