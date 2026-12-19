import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { useEffect } from "react";
import { api } from "../api";
import { forgetKeptForm } from "../components/hongbao-form/kept-form";
import {
  applySessionAttemptCooldown,
  clearAttemptCooldown,
} from "./attempt-cooldown";
import { isMaintenanceAnswer, noteMaintenance } from "./maintenance";
import { forgetRaiseReturn } from "./raise-return";

export type SessionResponse = InferResponseType<
  typeof api.api.session.$get,
  200
>;

export const sessionQueryKey = ["auth", "session"] as const;

const anonymousSession = {
  user: null,
  csrfToken: null,
  attemptCooldown: null,
} as SessionResponse;

let sessionGeneration = 0;
let forceAnonymousSession = false;

function isPrivateQueryKey(queryKey: readonly unknown[]) {
  return queryKey[0] !== "api-health";
}

export async function fetchSession({
  signal,
}: {
  signal?: AbortSignal;
}): Promise<SessionResponse> {
  if (forceAnonymousSession) return anonymousSession;
  const generation = sessionGeneration;
  const response = await api.api.session.$get(undefined, {
    init: { signal },
  });

  if (!response.ok) {
    noteMaintenance(await isMaintenanceAnswer(response));
    throw new Error(`身份检查失败：HTTP ${response.status}`);
  }

  noteMaintenance(false);
  const session = await response.json();
  return generation === sessionGeneration && !forceAnonymousSession
    ? session
    : anonymousSession;
}

type SessionAttemptCooldownSnapshot = SessionResponse & {
  attemptCooldown?: Parameters<typeof applySessionAttemptCooldown>[1];
};

export function useSession() {
  const query = useQuery({
    queryKey: sessionQueryKey,
    queryFn: ({ signal }) => fetchSession({ signal }),
    // A fresh data cache must not postpone detecting a session changed elsewhere.
    refetchOnWindowFocus: "always",
    // A failed check is said at once (the 顶栏 offers 重试): an automatic retry
    // would wait for the window to have focus and leave it "checking". A
    // component mounting must not read it again either: with no data, each
    // read starts as "pending", which remounts the components that show the
    // failure, which would read again.
    retry: false,
    retryOnMount: false,
  });
  const session = query.data as SessionAttemptCooldownSnapshot | undefined;
  const userId = session?.user?.id ?? null;
  const cooldown = session?.attemptCooldown;
  useEffect(() => {
    if (query.status !== "success") return;
    applySessionAttemptCooldown(userId, cooldown ?? null);
  }, [query.status, userId, cooldown]);
  return query;
}

function safeReturnTo(returnTo: string) {
  return returnTo.startsWith("/") &&
    !returnTo.startsWith("//") &&
    !returnTo.includes("\\")
    ? returnTo
    : "/";
}

export function getLoginHref(returnTo: string) {
  return `/api/auth/login?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

export function sessionIdentity(
  user: Pick<NonNullable<SessionResponse["user"]>, "id"> | null,
) {
  return user ? user.id : null;
}

/** Private presentation facts belong to one confirmed login session. */
export function sessionScope(session: SessionResponse | undefined) {
  return JSON.stringify([
    session?.user?.id ?? null,
    session?.csrfToken ?? null,
  ]);
}

export function useAccountSession(
  userId: string,
  identityScope: "account" | "session" = "account",
) {
  // Configuration submissions survive a token refresh for the same account;
  // personal participation facts explicitly require one login session.
  const queryClient = useQueryClient();
  const captureIdentity = () => {
    const session = queryClient.getQueryData<SessionResponse>(sessionQueryKey);
    return session?.user
      ? identityScope === "session"
        ? sessionScope(session)
        : sessionIdentity(session.user)
      : null;
  };
  const renderedIdentity = captureIdentity();
  const isCurrentIdentity = (identity: string | null | undefined) =>
    Boolean(identity) &&
    queryClient.getQueryState(sessionQueryKey)?.status === "success" &&
    queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.user?.id ===
      userId &&
    captureIdentity() === identity;
  return {
    captureIdentity,
    isCurrentIdentity,
    isCurrentSession: () => isCurrentIdentity(renderedIdentity),
  };
}

export function getAuthErrorMessage(authError: string | null) {
  if (!authError) {
    return null;
  }

  if (authError === "access_denied" || authError === "cancelled") {
    return "登录已取消，可以重新尝试。";
  }

  if (
    authError === "auth_not_configured" ||
    authError === "provider_unavailable" ||
    authError === "oauth_not_configured" ||
    authError === "service_unavailable"
  ) {
    return "登录服务暂时不可用，请稍后再试。";
  }

  if (authError === "invalid_state") {
    return "登录会话已失效，请重新登录。";
  }

  if (authError === "auth_failed") {
    return "登录没有完成，请重新尝试。";
  }

  return "登录没有完成，请重新尝试。";
}

/**
 * 退出登录 holds the session until the server has ended it: a failure leaves
 * the account signed in and says so (02 §9). Once it has, reads started
 * before it resolve as a guest, and every private query goes.
 */
export function useLogout(csrfToken: string | null | undefined) {
  const queryClient = useQueryClient();

  return useMutation({
    // 震动反馈: signing out leaves the page; nothing to feel.
    meta: { haptics: false },
    mutationFn: async () => {
      const response = await api.api.auth.logout.$post(undefined, {
        headers: csrfToken ? { "X-CSRF-Token": csrfToken } : undefined,
      });

      if (!response.ok) {
        noteMaintenance(await isMaintenanceAnswer(response));
        throw new Error(`退出登录失败：HTTP ${response.status}`);
      }

      return response.json();
    },
    onSuccess: async () => {
      sessionGeneration += 1;
      forceAnonymousSession = true;
      clearAttemptCooldown();
      await queryClient.cancelQueries({
        predicate: (query) => isPrivateQueryKey(query.queryKey),
      });
      queryClient.setQueryData<SessionResponse>(
        sessionQueryKey,
        anonymousSession,
      );
      queryClient.removeQueries({
        predicate: (query) =>
          isPrivateQueryKey(query.queryKey) && query.queryKey[0] !== "auth",
      });
      forceAnonymousSession = false;
      await queryClient.invalidateQueries({ queryKey: sessionQueryKey });
      // Signing out on purpose offers no form back (kept-form.ts): cleared
      // last, after a form open under it has left behind the gate and kept
      // what was typed (sweep 2026-11-21).
      forgetKeptForm();
      // So is the 红包 to go back to from 转入 (raise-return.ts).
      forgetRaiseReturn();
    },
  });
}
