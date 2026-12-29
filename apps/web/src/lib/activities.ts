import type {
  AccountHistorySummary,
  ActivityError,
  ActivityIssue,
  AttachedPageCheck,
  AttemptCooldown,
  CreateActivityInput,
  DeleteActivityInput,
  EndActivityInput,
  HumanCheckChallenge,
  JudgeNoticesNeeded,
  ManagedActivity,
  OpenActivityInput,
  PublicActivity,
  ScheduleActivityInput,
  UpdateActivityInput,
} from "@hb/contracts";
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { api } from "../api";
import { answered } from "./answered";
import { sessionQueryKey, useAccountSession } from "./auth";
import { MAINTENANCE, noteMaintenance } from "./maintenance";

export class ActivityRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly issues: ActivityIssue[] = [],
    public readonly retryAfterSeconds?: number,
    public readonly code?: string,
    public readonly attemptCooldown?: AttemptCooldown | null,
    /** HUMAN_CHECK_REQUIRED: what the Turnstile widget needs. */
    public readonly humanCheck?: HumanCheckChallenge,
    /** JUDGE_NOTICES: how many 微通知 it asks for, and how many there are. */
    public readonly judgeNotices?: JudgeNoticesNeeded,
  ) {
    super(message);
  }
}

/**
 * The server turned the request down and did nothing; its message says why.
 * From 500 up (or with no answer at all) the outcome is unknown, except in
 * 维护模式, which turns every request away before it does anything.
 */
export function refused(error: unknown): error is ActivityRequestError {
  return (
    error instanceof ActivityRequestError &&
    (error.status < 500 || error.code === MAINTENANCE)
  );
}

/**
 * A failure in words for a notice: the server's refusal or the app's own
 * error as thrown; `unknown` — the flow's own words — when there was no
 * answer (fetch's TypeError), an answer that was not JSON (SyntaxError), an
 * abort, or a 5xx whose outcome is not known (07 §1; sweep 2026-11-21).
 */
export function failureText(failure: unknown, unknown: string) {
  if (failure instanceof ActivityRequestError)
    return refused(failure) ? failure.message : unknown;
  return failure instanceof Error &&
    !(
      failure instanceof TypeError ||
      failure instanceof SyntaxError ||
      failure instanceof DOMException
    )
    ? failure.message
    : unknown;
}

/**
 * An error answer in the product's words (07 §1). The server's own
 * refusals are written in Chinese and kept; what comes in English — the
 * session's "Authentication required" and "Invalid CSRF token", a 500's
 * "Unexpected API error" — or not as JSON at all (a gateway's 502) is said
 * plainly by its status instead of shown as it came (sweep 2026-11-21).
 */
function answerText(status: number, body: ActivityError | undefined) {
  const message = body?.error?.message;
  if (status === 409 && body?.error?.code === "ACTIVITY_VERSION_CONFLICT")
    return "红包内容已发生变化，请刷新后再试。";
  if (message && /\p{Script=Han}/u.test(message)) return message;
  if (status === 401) return "登录已失效，请重新登录。";
  if (status === 403) return "登录状态变了，请刷新页面后再试。";
  if (status === 429) return "尝试过于频繁，请稍后再试。";
  if (status >= 500) return "网络或服务出了问题，结果还没确认。";
  return "请求没有完成，请稍后再试。";
}

export async function readResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let body: ActivityError | undefined;
    try {
      body = (await response.json()) as ActivityError;
    } catch {
      // The gateway may fail before a JSON response can be produced.
    }
    noteMaintenance(
      response.status === 503 && body?.error?.code === MAINTENANCE,
    );
    throw new ActivityRequestError(
      answerText(response.status, body),
      response.status,
      body?.error?.issues,
      retryAfter(response.headers.get("Retry-After")),
      body?.error?.code,
      (body as { attemptCooldown?: AttemptCooldown | null } | undefined)
        ?.attemptCooldown ?? null,
      body?.humanCheck,
      body?.judgeNotices,
    );
  }
  noteMaintenance(false);
  return (await response.json()) as T;
}

function retryAfter(value: string | null) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const until = Date.parse(value);
  return Number.isFinite(until)
    ? Math.max(0, Math.ceil((until - Date.now()) / 1000))
    : undefined;
}

/**
 * A polled list's refetchInterval: `every` while it is one batch long, then
 * no more. A poll reads every batch the list holds again, one after another,
 * so one scrolled ten batches down sent ten requests every 15 s; that far
 * down, new rows at its top are out of sight anyway. Coming back to it,
 * 刷新 and a write that changes it still read all of it again (07 §1;
 * sweep 2026-11-21).
 */
export function listPoll(every: number | false) {
  return (query: {
    state: { data?: { pages: readonly unknown[] } | undefined };
  }) =>
    every !== false && (query.state.data?.pages.length ?? 1) <= 1
      ? every
      : false;
}

/** 红包记录's two lists: only the tab on screen (`live`) polls. */
export function historyListRefreshOptions(live: boolean) {
  return {
    refetchInterval: listPoll(live ? 15_000 : false),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  } as const;
}

type PageFocusRefetch = () => unknown;

const mountedPageFocusRefreshes = new Set<PageFocusRefetch>();
let pageFocusRefreshTimer: number | undefined;
let pageFocusRefreshListening = false;

function flushPageFocusRefreshes() {
  pageFocusRefreshTimer = undefined;
  if (document.visibilityState === "hidden") return;
  for (const refresh of Array.from(mountedPageFocusRefreshes)) void refresh();
}

function schedulePageFocusRefresh() {
  if (document.visibilityState === "hidden") return;
  if (pageFocusRefreshTimer !== undefined) return;
  pageFocusRefreshTimer = window.setTimeout(flushPageFocusRefreshes, 100);
}

function ensurePageFocusRefreshListeners() {
  if (pageFocusRefreshListening) return;
  window.addEventListener("focus", schedulePageFocusRefresh);
  document.addEventListener("visibilitychange", schedulePageFocusRefresh);
  pageFocusRefreshListening = true;
}

function cleanupPageFocusRefreshListeners() {
  if (!pageFocusRefreshListening || mountedPageFocusRefreshes.size > 0) return;
  window.removeEventListener("focus", schedulePageFocusRefresh);
  document.removeEventListener("visibilitychange", schedulePageFocusRefresh);
  if (pageFocusRefreshTimer !== undefined) {
    window.clearTimeout(pageFocusRefreshTimer);
    pageFocusRefreshTimer = undefined;
  }
  pageFocusRefreshListening = false;
}

export function useMountedPageFocusRefresh(
  refetch: (options?: { cancelRefetch?: boolean }) => unknown,
) {
  useEffect(() => {
    const refresh = () => refetch({ cancelRefetch: false });
    mountedPageFocusRefreshes.add(refresh);
    ensurePageFocusRefreshListeners();
    return () => {
      mountedPageFocusRefreshes.delete(refresh);
      cleanupPageFocusRefreshListeners();
    };
  }, [refetch]);
}

export const activityKeys = {
  mine: (userId: string) => ["activity-private", userId] as const,
  detail: (userId: string, id: string) =>
    ["activity-private", userId, "detail", id] as const,
  public: (id: string, userId: string | null) =>
    ["activity-public", id, userId] as const,
};

/**
 * 我的 / 历史's numbers: they move with one's own claims and 红包, whose
 * reads mark them stale (participation-cache.ts, below); read again then
 * and back on the page, not every 15 s as the lists are.
 */
export function useHistorySummary(userId: string) {
  const query = useQuery({
    queryKey: ["history-private", userId, "summary"],
    queryFn: async ({ signal }) =>
      readResponse<AccountHistorySummary>(
        await answered("/api/me/history-summary", {
          signal,
          cache: "no-store",
        }),
      ),
    retry: false,
    refetchOnWindowFocus: false,
  });
  useMountedPageFocusRefresh(query.refetch);
  return query;
}

/** 我参与的's number: its list, asked with `played`, has both. */
export const joinedCountOf = (summary: AccountHistorySummary) =>
  summary.participatedCount + (summary.playedCount ?? 0);

export function useManagedActivity(
  userId: string,
  id: string,
  enabled = true,
  /** How often to read it again (the 红包 page: only a 草稿's). */
  poll: number | false = 15_000,
) {
  return useQuery({
    queryKey: activityKeys.detail(userId, id),
    enabled,
    queryFn: async ({ signal }) =>
      readResponse<{ activity: ManagedActivity }>(
        await api.api.me.activities[":id"].$get(
          { param: { id } },
          { init: { signal, cache: "no-store" } },
        ),
      ),
    retry: false,
    refetchInterval: enabled ? poll : false,
  });
}

export type PublicActivityDetail = {
  activity: PublicActivity;
  readGeneration: number;
  /** Actual successful activity read, preserved across cache projections. */
  readAt?: number;
};

let publicActivityReadGeneration = 0;

/** Cache writes retain this source marker; only actual detail reads advance it. */
export function nextPublicActivityReadGeneration(previous = 0) {
  publicActivityReadGeneration =
    Math.max(publicActivityReadGeneration, previous) + 1;
  return publicActivityReadGeneration;
}

/** The public read of a 红包, as its page asks for it. */
export function publicActivityQuery(
  client: QueryClient,
  id: string,
  userId: string | null,
) {
  return {
    queryKey: activityKeys.public(id, userId),
    queryFn: async ({
      signal,
    }: {
      signal: AbortSignal;
    }): Promise<PublicActivityDetail> => {
      const result = await readResponse<{ activity: PublicActivity }>(
        await api.api.activities[":id"].$get(
          { param: { id } },
          { init: { signal, cache: "no-store" } },
        ),
      );
      signal.throwIfAborted();
      return {
        ...result,
        readAt: Date.now(),
        readGeneration: nextPublicActivityReadGeneration(
          client.getQueryData<PublicActivityDetail>(
            activityKeys.public(id, userId),
          )?.readGeneration ?? 0,
        ),
      };
    },
    retry: false,
  };
}

export function usePublicActivity(
  id: string,
  userId: string | null,
  enabled: boolean,
  /**
   * How often to read it again, from what was read last; false: not at all
   * (pushed instead, or nothing left to change). Coming back to the page
   * reads it again only while it polls. One that is not there (deleted, or
   * no such 红包) is not asked for again.
   */
  poll: (activity: PublicActivity | undefined) => number | false = () => 5_000,
) {
  const client = useQueryClient();
  const missing = (error: unknown) =>
    error instanceof ActivityRequestError && error.status === 404;
  const query = useQuery({
    ...publicActivityQuery(client, id, userId),
    enabled,
    refetchInterval: (query) =>
      enabled && !missing(query.state.error)
        ? poll(query.state.data?.activity)
        : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });
  const refetch = useCallback(
    () => query.refetch({ cancelRefetch: false }),
    [query.refetch],
  );
  const polling =
    enabled && !missing(query.error) && poll(query.data?.activity) !== false;
  useMountedPageFocusRefresh(
    useCallback(() => (polling ? refetch() : undefined), [polling, refetch]),
  );
  useEffect(() => {
    if (!enabled)
      void client.cancelQueries({
        queryKey: activityKeys.public(id, userId),
        exact: true,
      });
  }, [client, id, userId, enabled]);
  return { ...query, refetch };
}

/** A deleted draft leaves every cache (its page, its 口令, the lists). */
export function forgetDeletedActivity(
  queryClient: QueryClient,
  userId: string,
  id: string,
) {
  queryClient.removeQueries({ queryKey: activityKeys.detail(userId, id) });
  queryClient.removeQueries({ queryKey: ["activity-public", id] });
  queryClient.removeQueries({ queryKey: ["password-private", userId, id] });
  void queryClient.invalidateQueries({ queryKey: activityKeys.mine(userId) });
  void queryClient.invalidateQueries({
    queryKey: ["history-private", userId],
  });
}

export function useActivityWrites(
  userId: string,
  csrfToken: string,
  id?: string,
) {
  const queryClient = useQueryClient();
  const options = { headers: { "X-CSRF-Token": csrfToken }, fetch: answered };
  const account = useAccountSession(userId);
  const onError = (
    error: Error,
    _variables: unknown,
    identity: string | null | undefined,
  ) => {
    if (!account.isCurrentIdentity(identity)) return;
    if (error instanceof ActivityRequestError && error.status === 401) {
      queryClient.setQueryData(sessionQueryKey, {
        user: null,
        csrfToken: null,
      });
      queryClient.removeQueries({ queryKey: activityKeys.mine(userId) });
    }
  };
  const onSuccess = async (
    { activity }: { activity: ManagedActivity },
    _variables: unknown,
    identity: string | null | undefined,
  ) => {
    if (!account.isCurrentIdentity(identity)) return;
    const detailKey = activityKeys.detail(userId, activity.id);
    // An older poll must not replace the configuration just confirmed by PATCH.
    await queryClient.cancelQueries({ queryKey: detailKey });
    if (!account.isCurrentIdentity(identity)) return;
    queryClient.setQueryData(detailKey, {
      activity,
    });
    void queryClient.invalidateQueries({
      queryKey: [...detailKey, "records"],
    });
    // Saving is complete. Refresh dependent projections without holding the form.
    void queryClient.invalidateQueries({
      queryKey: activityKeys.mine(userId),
      predicate: (query) =>
        query.queryKey[2] !== "detail" || query.queryKey[3] !== activity.id,
    });
    void queryClient.invalidateQueries({
      queryKey: ["history-private", userId],
    });
    void queryClient.invalidateQueries({
      queryKey: ["activity-public", activity.id],
    });
    void queryClient.invalidateQueries({ queryKey: ["discovery"] });
    void queryClient.invalidateQueries({ queryKey: ["topic-activities"] });
    void queryClient.invalidateQueries({
      queryKey: ["password-private", userId, activity.id],
    });
    void queryClient.invalidateQueries({
      queryKey: ["activity-roster", activity.id],
    });
  };
  return {
    isCurrentSession: account.isCurrentSession,
    /**
     * A read of it taken on the way (use-submit, after a 409): into its
     * page's cache as a save's answer goes, unless a newer one is there,
     * so the next save sends the version it has now (sweep 2026-11-21).
     */
    adopt: async (activity: ManagedActivity) => {
      if (!account.isCurrentSession()) return;
      const detailKey = activityKeys.detail(userId, activity.id);
      await queryClient.cancelQueries({ queryKey: detailKey, exact: true });
      const cached = queryClient.getQueryData<{ activity: ManagedActivity }>(
        detailKey,
      );
      if (!account.isCurrentSession()) return;
      if (cached && cached.activity.version > activity.version) return;
      queryClient.setQueryData(detailKey, { activity });
    },
    create: useMutation({
      // 震动反馈: the form feels its own save (use-submit).
      meta: { haptics: false },
      onMutate: account.captureIdentity,
      mutationFn: async (json: CreateActivityInput) =>
        readResponse<{ activity: ManagedActivity }>(
          await api.api.activities.$post({ json: json as never }, options),
        ),
      onSuccess,
      onError,
    }),
    update: useMutation({
      // 震动反馈: the form feels its own save (use-submit).
      meta: { haptics: false },
      onMutate: account.captureIdentity,
      mutationFn: async (json: UpdateActivityInput) => {
        if (!id) throw new Error("缺少红包标识");
        return readResponse<{ activity: ManagedActivity }>(
          await api.api.me.activities[":id"].$patch(
            { param: { id }, json: json as never },
            options,
          ),
        );
      },
      onSuccess,
      onError,
    }),
    open: useMutation({
      onMutate: account.captureIdentity,
      mutationFn: async (json: OpenActivityInput) => {
        if (!id) throw new Error("缺少红包标识");
        return readResponse<{ activity: ManagedActivity }>(
          await api.api.me.activities[":id"].open.$post(
            { param: { id }, json: json as never },
            options,
          ),
        );
      },
      onSuccess,
      onError,
    }),
    // 定时开放 (scheduled-opening §1): by its own id, as /new saves first.
    schedule: useMutation({
      onMutate: account.captureIdentity,
      mutationFn: async ({
        activityId,
        ...json
      }: ScheduleActivityInput & { activityId: string }) =>
        readResponse<{ activity: ManagedActivity }>(
          await api.api.me.activities[":id"].schedule.$post(
            { param: { id: activityId }, json: json as never },
            options,
          ),
        ),
      // Its 红包 page says 待开放 from the public read: done once that is
      // read again, so a dialog closes on the page as it now is.
      onSuccess: async (answer, variables, identity) => {
        await onSuccess(answer, variables, identity);
        await queryClient.invalidateQueries({
          queryKey: ["activity-public", answer.activity.id],
        });
      },
      onError,
    }),
    end: useMutation({
      onMutate: account.captureIdentity,
      mutationFn: async (json: EndActivityInput) => {
        if (!id) throw new Error("缺少红包标识");
        return readResponse<{ activity: ManagedActivity }>(
          await api.api.me.activities[":id"].end.$post(
            { param: { id }, json: json as never },
            options,
          ),
        );
      },
      onSuccess,
      onError,
    }),
    remove: useMutation({
      onMutate: account.captureIdentity,
      mutationFn: async (json: DeleteActivityInput) => {
        if (!id) throw new Error("缺少红包标识");
        return readResponse<{
          id: string;
          deleted: true;
          deletedAt: string;
          version: number;
        }>(
          await api.api.me.activities[":id"].$delete(
            { param: { id }, json: json as never },
            options,
          ),
        );
      },
      onSuccess: (result, _variables, identity) => {
        if (!account.isCurrentIdentity(identity)) return;
        forgetDeletedActivity(queryClient, userId, result.id);
      },
      onError,
    }),
  };
}

/**
 * 附带网页 (docs/attached-page-design.md §2.1): may this site show the page
 * in a frame, by its own headers, read by the API; once a minute at most.
 */
export function useAttachedPageCheck(url: string | null) {
  return usePageCheck(url, "");
}

/**
 * A 判定器's page to fill its params on (docs/judge-wake-design.md §7.2),
 * held to what opening asks of it: `problem` says what is wrong now.
 */
export function useFormPageCheck(url: string | null) {
  return usePageCheck(url, "&for=form");
}

function usePageCheck(url: string | null, use: "" | "&for=form") {
  return useQuery({
    queryKey: ["attached-page-check", url, use],
    enabled: url !== null,
    queryFn: async ({ signal }) =>
      readResponse<AttachedPageCheck>(
        await answered(
          `/api/me/attached-page/check?url=${encodeURIComponent(url ?? "")}${use}`,
          { signal, cache: "no-store" },
        ),
      ),
    staleTime: 60_000,
    retry: false,
  });
}
