import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { type SessionResponse, sessionQueryKey, useSession } from "./auth";
import { useMaintenance } from "./maintenance";

export type SessionUser = NonNullable<SessionResponse["user"]>;

/**
 * Who is signed in. A guest, the identity check still on its way, or a
 * first check that failed all read as no account: the site works on as a
 * guest, and the 顶栏 offers to check again (02 §9).
 */
export function useSessionUser(): SessionUser | null {
  return useIdentity().user;
}

/**
 * The identity check itself: for the 顶栏, the 用户卡片 and gated pages.
 * A check read again after a failure stays "failed" (and "checking") until
 * it answers: the query itself goes back to pending while it reads.
 *
 * An account once confirmed stays while a later check gets no answer (back
 * at the tab before the network is, a server's hiccup): that says nothing
 * about the sign-in, and taking the account away closed whatever was being
 * filled in. An answer, whichever it is, is taken at once; and the server
 * checks every request itself.
 */
export function useIdentity() {
  const session = useSession();
  const maintenance = useMaintenance();
  const lastFailed = session.errorUpdatedAt > session.dataUpdatedAt;
  const unanswered = session.isError || lastFailed;
  const user = session.data?.user ?? null;
  const failed = unanswered && user === null;
  return {
    /** The first answer has arrived (or failed). */
    ready: !session.isPending || lastFailed,
    failed,
    /** It failed because the API is in 维护模式 (lib/maintenance.ts). */
    maintenance: unanswered && maintenance,
    checking: session.isFetching,
    user,
    csrfToken: user ? (session.data?.csrfToken ?? null) : null,
    retry: () => session.refetch(),
  };
}

/** How often a confirmed account's check is asked again without an answer. */
const RECHECK_MS = 20_000;

/**
 * While the last check of a confirmed account got no answer, asks again
 * every RECHECK_MS the tab is on screen. 维护模式 has its own
 * (useMaintenanceRecovery); a guest has the 顶栏's 重试.
 */
export function useIdentityRecheck() {
  const client = useQueryClient();
  const session = useSession();
  const maintenance = useMaintenance();
  const unanswered =
    session.isError && Boolean(session.data?.user) && !maintenance;
  useEffect(() => {
    if (!unanswered) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void client.refetchQueries(
        { queryKey: sessionQueryKey },
        { cancelRefetch: false },
      );
    }, RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [unanswered, client]);
}

/** The account at the time of an event, outside rendering. */
export function sessionUserOf(queryClient: QueryClient): SessionUser | null {
  return (
    queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user ?? null
  );
}
