import type {
  ActivityParticipationResponse,
  ClaimActivityInput,
  ClaimDetail,
  ClaimResult,
  DrawSummary,
} from "@hb/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { api } from "../api";
import { ActivityRequestError, readResponse } from "./activities";
import { activityToolsEnabled } from "./activity-tools-release";
import {
  applyAttemptCooldown,
  applyRetryAfterCooldown,
} from "./attempt-cooldown";
import { beginAttempt, settleAttempt } from "./attempt-history";
import { passwordMatchResult } from "./attempt-history-result";
import {
  type SessionResponse,
  sessionQueryKey,
  sessionScope,
  useAccountSession,
} from "./auth";
import { rereadJudgments } from "./judge";
import { liveActivityAtom } from "./live-state";
import { noteSent } from "./page-asks";
import {
  canSkipDrawRefresh,
  claimDetailKey,
  isCompleteParticipation,
  type ParticipationCache,
  participationKey,
  participationNeedsFullRead,
  participationRefresh,
  syncParticipationResult,
} from "./participation-cache";

export const claimKeys = {
  mine: (userId: string) => ["claim-private", userId] as const,
  participations: (userId: string) =>
    ["participation-private", userId] as const,
  participation: participationKey,
  detail: claimDetailKey,
};

/** A draw's registrants read their result within this, not all at once. */
const DRAW_READ_SPREAD_MS = 3_000;

export function useCurrentParticipation(
  userId: string,
  activityId: string,
  enabled = true,
  drawState?: DrawSummary["state"],
  /** Its changes arrive over the live channel (lib/live.ts): no polling. */
  live = false,
) {
  const client = useQueryClient();
  const account = useAccountSession(userId, "session");
  const key = participationKey(userId, activityId);
  const identity = sessionScope(
    client.getQueryData<SessionResponse>(sessionQueryKey),
  );
  const scope = JSON.stringify([userId, activityId, enabled, identity]);
  const cached = client.getQueryState<ParticipationCache>(key);
  const refresh = useRef({
    scope,
    fullReadRequested: participationNeedsFullRead(
      cached?.data,
      cached?.dataUpdatedAt ?? 0,
      cached?.isInvalidated,
    ),
    drawState,
    request: null as { full: boolean; scope: string } | null,
    /** Read because its draw moved: what is written, no refresh. */
    drawRead: false,
  });
  if (refresh.current.scope !== scope)
    refresh.current = {
      scope,
      fullReadRequested: participationNeedsFullRead(
        cached?.data,
        cached?.dataUpdatedAt ?? 0,
        cached?.isInvalidated,
      ),
      drawState,
      request: null,
      drawRead: false,
    };
  const query = useQuery<ParticipationCache>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const accountIdentity = account.captureIdentity();
      const requestScope = sessionScope(
        client.getQueryData<SessionResponse>(sessionQueryKey),
      );
      const state = refresh.current;
      const full =
        state.fullReadRequested ||
        client.getQueryData<ParticipationCache>(key)?.readSessionScope !==
          requestScope ||
        (!state.drawRead &&
          !canSkipDrawRefresh(
            client.getQueryData<ParticipationCache>(key),
            drawState,
          ));
      state.fullReadRequested = false;
      state.drawRead = false;
      const request = { full, scope: requestScope };
      state.request = request;
      const began = Date.now();
      try {
        const result = await readResponse<ActivityParticipationResponse>(
          await fetch(
            `/api/activities/${encodeURIComponent(activityId)}/participation${full ? "" : "?refresh=0"}`,
            { signal, cache: "no-store" },
          ),
        );
        if (
          signal.aborted ||
          !account.isCurrentIdentity(accountIdentity) ||
          requestScope !==
            sessionScope(client.getQueryData<SessionResponse>(sessionQueryKey))
        )
          throw new DOMException("请求已失效", "AbortError");
        // 代码判定: moved or spoken to since (a 到点执行, someone else's
        // turn), and nobody pushed it: 我的记录 has a line it lacks.
        const before = client.getQueryData<ParticipationCache>(key)?.standing;
        if (
          before &&
          JSON.stringify(before) !== JSON.stringify(result.standing)
        )
          rereadJudgments(client, userId, activityId, began);
        return {
          ...result,
          readSessionScope: requestScope,
          readAt: Date.now(),
        };
      } finally {
        if (state.request === request) state.request = null;
      }
    },
    enabled,
    retry: false,
    staleTime: (query) =>
      isCompleteParticipation(query.state.data) ? 15_000 : 0,
    refetchInterval: (query) =>
      live ? false : participationRefresh(query.state.data, drawState),
  });
  const refetch = useCallback(() => {
    // Join an existing full read; a manual refresh upgrades a snapshot-only read.
    if (refresh.current.request?.full)
      return query.refetch({ cancelRefetch: false });
    refresh.current.fullReadRequested = true;
    return query.refetch();
  }, [query.refetch]);
  const checkedSession = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || query.data?.readSessionScope === identity) return;
    if (query.isFetching && refresh.current.request?.scope === identity) {
      checkedSession.current = scope;
      return;
    }
    const cancelled =
      query.error instanceof DOMException && query.error.name === "AbortError";
    if (checkedSession.current === scope && query.error && !cancelled) return;
    checkedSession.current = scope;
    let active = true;
    void client
      .cancelQueries({
        queryKey: participationKey(userId, activityId),
        exact: true,
      })
      .then(() => {
        if (
          !active ||
          identity !==
            sessionScope(client.getQueryData<SessionResponse>(sessionQueryKey))
        )
          return;
        refresh.current.fullReadRequested = true;
        void query.refetch();
      });
    return () => {
      active = false;
    };
  }, [
    client,
    enabled,
    identity,
    scope,
    query.data?.readSessionScope,
    query.isFetching,
    query.error,
    query.refetch,
    userId,
    activityId,
  ]);
  // A draw moved on (closed, drawn): only a registration's own result
  // changed. Its registrant reads what is written, with no refresh of the
  // 红包's object, which draws by its own alarm, spread over a few seconds.
  // Every signed-in viewer refreshing it at once queued hundreds of
  // operations in its line just as it drew (2026-11-05).
  const registered = Boolean(query.data?.registration);
  const queryRefetch = query.refetch;
  useEffect(() => {
    const previous = refresh.current.drawState;
    refresh.current.drawState = drawState;
    // The first public response must not repeat the parallel participation GET.
    if (
      !enabled ||
      !registered ||
      previous === undefined ||
      drawState === undefined ||
      previous === drawState
    )
      return;
    const timer = window.setTimeout(() => {
      refresh.current.drawRead = true;
      void queryRefetch({ cancelRefetch: false });
    }, Math.random() * DRAW_READ_SPREAD_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, registered, drawState, queryRefetch]);
  return {
    ...query,
    data: query.data?.readSessionScope === identity ? query.data : undefined,
    refetch,
  };
}

/**
 * What the viewer does about a payment Credit found no account for: the
 * page reads where it went from the answer, and hears the rest over the
 * live channel.
 */
function useHeldPaymentWrite<Input extends { claimId: string }>(
  userId: string,
  activityId: string,
  request: (input: Input) => Promise<{ claim: ClaimDetail }>,
) {
  const queryClient = useQueryClient();
  const account = useAccountSession(userId, "session");
  const key = participationKey(userId, activityId);
  return useMutation({
    gcTime: 0,
    onMutate: () => ({ identity: account.captureIdentity() }),
    mutationFn: request,
    onSuccess: async ({ claim }, _input, context) => {
      if (!account.isCurrentIdentity(context?.identity)) return;
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      queryClient.setQueryData<ParticipationCache>(key, (previous) =>
        previous?.claim?.id === claim.id
          ? { ...previous, claim }
          : previous?.registration?.claim?.id === claim.id
            ? {
                ...previous,
                registration: { ...previous.registration, claim },
              }
            : previous,
      );
      void queryClient.invalidateQueries({
        queryKey: ["claim-private", userId],
        predicate: (query) => query.queryKey[2] !== "participation",
      });
    },
    onError: (_error, _input, context) => {
      // Refused (too late, or it moved): show where it stands now.
      if (account.isCurrentIdentity(context?.identity))
        void queryClient.invalidateQueries({ queryKey: key, exact: true });
    },
  });
}

/**
 * Sends the viewer's payment again after the upstream found no LINUX DO
 * Credit account for them (api: payments/resend.ts): only while its
 * `resendUntil` lasts.
 */
export function useResendPayment(
  userId: string,
  csrfToken: string,
  activityId: string,
) {
  return useHeldPaymentWrite<{ claimId: string }>(
    userId,
    activityId,
    async ({ claimId }) =>
      readResponse<{ claim: ClaimDetail }>(
        await api.api.me.claims[":id"].resend.$post(
          { param: { id: claimId } },
          { headers: { "X-CSRF-Token": csrfToken } },
        ),
      ),
  );
}

/**
 * 转入🐟额 (docs/claim-convert-design.md §6.3): the same payment into the
 * viewer's 🐟额 instead, for the `credit` they were shown; refused when it
 * is no longer that. Outside the typed client, so a plain request.
 */
export function useConvertPayment(
  userId: string,
  csrfToken: string,
  activityId: string,
) {
  return useHeldPaymentWrite<{ claimId: string; credit: string }>(
    userId,
    activityId,
    async ({ claimId, credit }) =>
      readResponse<{ claim: ClaimDetail }>(
        await fetch(`/api/me/claims/${encodeURIComponent(claimId)}/convert`, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
          },
          body: JSON.stringify({ credit }),
        }),
      ),
  );
}

/**
 * Once the time to choose is over (docs/claim-convert-design.md §8.2), the
 * viewer's claim is read again, once: the server says then how it goes on.
 */
export function useReadClaimAgain(userId: string, activityId: string) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: participationKey(userId, activityId),
      exact: true,
    });
  }, [queryClient, userId, activityId]);
}

/**
 * useClaimReward's mutations, one key for every 红包: the id is in their
 * variables. The live channel (lib/live.ts) asks it whether this tab's own
 * claim in a 红包 still waits for its answer.
 */
export const claimMutationKey = ["claim"] as const;

/**
 * Outcomes after which the 红包 itself may be newer than the page's read,
 * with nothing sure to push it: read again even on the live channel.
 */
const PUBLIC_MOVED = new Set<ClaimResult["result"]>([
  "draft",
  "ended",
  "archived",
]);

/** Claim, or sign up for a timed draw, in one 红包 (the id travels with it). */
export function useClaimReward(userId: string, csrfToken: string) {
  const queryClient = useQueryClient();
  const store = useStore();
  const account = useAccountSession(userId, "session");
  return useMutation({
    mutationKey: claimMutationKey,
    // 震动反馈: the claim flow feels its own result.
    meta: { haptics: false },
    gcTime: 0,
    onMutate: async ({ input }: { id: string; input: ClaimActivityInput }) => {
      noteSent();
      return {
        identity: account.captureIdentity(),
        ticket:
          // 口令 only: what a 代码判定 claimant types is not a 口令 to keep.
          activityToolsEnabled &&
          input.participationMode !== "direct" &&
          input.participationMode !== "code"
            ? await beginAttempt(
                userId,
                input.password,
                input.submissionId,
                input.discoveryId,
              )
            : null,
      };
    },
    mutationFn: async ({
      id,
      input,
    }: {
      id: string;
      input: ClaimActivityInput;
    }) =>
      readResponse<ClaimResult>(
        await api.api.activities[":id"].claim.$post(
          { param: { id }, json: input },
          { headers: { "X-CSRF-Token": csrfToken } },
        ),
      ),
    onSuccess: async (result, { id, input: _variables }, context) => {
      const identity = context?.identity;
      if (!account.isCurrentIdentity(identity)) return;
      const matched = passwordMatchResult(result);
      if (_variables.participationMode !== "direct" && context?.ticket)
        void settleAttempt(context.ticket, matched, matched ? [id] : []);
      applyAttemptCooldown(
        userId,
        (
          result as {
            attemptCooldown?: Parameters<typeof applyAttemptCooldown>[1];
          }
        ).attemptCooldown ?? null,
      );
      if (
        !(await syncParticipationResult(queryClient, userId, id, result, () =>
          account.isCurrentIdentity(identity),
        ))
      )
        return;
      // On the live channel the 红包 arrives pushed: the whole read after a
      // share or a sign-up, 代码判定's count, pool, view and 动态 after a
      // judgment. Read here too, it was one more whole read per claim, 15
      // D1 queries for 矿洞夺宝, thrown away when the push landed (sweep
      // 2026-11-21, L3). Off the channel (turned away, or claimed from
      // another page), it is read.
      if (store.get(liveActivityAtom) !== id || PUBLIC_MOVED.has(result.result))
        void queryClient.invalidateQueries({
          queryKey: ["activity-public", id],
        });
      void queryClient.invalidateQueries({
        queryKey: ["activity-private", userId],
      });
      void queryClient.invalidateQueries({ queryKey: ["discovery"] });
      void queryClient.invalidateQueries({ queryKey: ["topic-activities"] });
      void queryClient.invalidateQueries({
        queryKey: ["activity-roster", id],
      });
      // 口令 only: a direct or 代码判定 红包 has none to read (sweep
      // 2026-11-21, L7).
      if (
        _variables.participationMode !== "direct" &&
        _variables.participationMode !== "code"
      )
        void queryClient.invalidateQueries({
          queryKey: ["password-private", userId, id],
        });
    },
    onError: (error, { id, input: _variables }, context) => {
      const identity = context?.identity;
      if (!account.isCurrentIdentity(identity)) return;
      if (_variables.participationMode !== "direct" && context?.ticket)
        void settleAttempt(context.ticket, null);
      // 商户余额不足 (docs/payout-stop-design.md §6): a press that meets a
      // wait which has just started reads the 红包 again, so its page shows
      // the pause now rather than when the sweep's push arrives (sweep
      // 2026-11-21, F1).
      if (
        error instanceof ActivityRequestError &&
        error.code === "MERCHANT_FUNDS_PAUSED"
      )
        void queryClient.invalidateQueries({
          queryKey: ["activity-public", id],
        });
      if (error instanceof ActivityRequestError && error.status === 429) {
        if (error.attemptCooldown)
          applyAttemptCooldown(userId, error.attemptCooldown);
        else applyRetryAfterCooldown(userId, error.retryAfterSeconds);
      }
      if (error instanceof ActivityRequestError && error.status === 401) {
        queryClient.setQueryData(sessionQueryKey, {
          user: null,
          csrfToken: null,
        });
        queryClient.removeQueries({ queryKey: ["claim-private"] });
        queryClient.removeQueries({ queryKey: ["activity-private"] });
      }
    },
  });
}

/**
 * 取消排队 (docs/claim-capacity-design.md §3 第 1 期): their claim still
 * waiting for its share leaves the line. Mounted outside the typed client
 * (api: activities/cancel-routes.ts), so a plain request. Null when done,
 * else what to say.
 */
export async function leaveClaimQueue(
  activityId: string,
  submissionId: string,
  csrfToken: string,
): Promise<string | null> {
  try {
    const response = await fetch(
      `/api/activities/${encodeURIComponent(activityId)}/claim/cancel`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({ submissionId }),
      },
    );
    if (response.ok) return null;
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    return body.error?.message ?? "取消没有完成，请再试一次。";
  } catch {
    return "取消没有完成：网络出了问题，请再试一次。";
  }
}
