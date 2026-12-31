import {
  type AdminActivityDetail,
  type AdminActivityListItem,
  type AdminAuditEntry,
  type AdminCursorList,
  type AdminJudgeBackendStop,
  type AdminJudgeBackends,
  type AdminJudgeCuration,
  type AdminJudgeUsage,
  type AdminOverview,
  type AdminPaymentDetailResponse,
  type AdminPaymentListItem,
  type AdminSendControl,
  type AdminUserDetail,
  type AdminUserListItem,
  type AdminWaiting,
  type AttemptRateLimitsResponse,
  adminWaitingCounts,
  type JudgeSettingChange,
  type JudgeSettings,
  type ShareQuotaSettingChange,
  type ShareQuotaSettings,
  type UpdateAttemptRateLimitsInput,
  type UpdateJudgeSettingsInput,
  type UpdateShareQuotaSettingsInput,
} from "@hb/contracts";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { readResponse } from "./activities";
import { adminIdentity } from "./admin-identity";
import { sessionQueryKey, useSession } from "./auth";
import { useIdentity } from "./session";

// 网站管理 (/admin): production's read-only admin API, and the settings
// an admin can change (尝试间隔, 判定器设置; 🐟额's are in admin-balance.ts).
// Every read is kept under the session that made it (query-cache.ts drops
// them when the session changes, and turns a 401 or 403 into the account it
// now is).

/** The admin session reads belong to. */
export function useAdminIdentity() {
  const session = useSession();
  return session.data ? adminIdentity(session.data) : "anonymous";
}

export const adminKey = (identity: string, ...rest: unknown[]) =>
  ["admin-private", identity, ...rest] as const;

export async function readAdmin<T>(
  path: string,
  params: Record<string, string | undefined>,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value) query.set(key, value);
  const search = query.toString();
  return readResponse<T>(
    await fetch(`/api/admin/${path}${search ? `?${search}` : ""}`, {
      signal,
      cache: "no-store",
    }),
  );
}

const overviewRead = (identity: string) => ({
  queryKey: adminKey(identity, "overview"),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    readAdmin<AdminOverview>("overview", {}, signal),
});

const maintenanceStopped = (waiting: AdminWaiting | null | undefined) =>
  waiting?.maintenance?.stoppedSince != null;

/**
 * 概览: read every 30 s, and again when the window comes back. The red dot
 * on the 站长's avatar is the session's, which no poll reads: when the two
 * no longer agree on 定时维护停了, the session is read again, once. One
 * that still disagrees is left until either of them changes.
 */
export function useAdminOverview() {
  const session = useSession();
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  const overview = useQuery({
    ...overviewRead(identity),
    retry: false,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const dot = maintenanceStopped(session.data?.user?.adminWaiting);
  // Nothing read yet says nothing.
  const read = overview.data ? maintenanceStopped(overview.data.waiting) : dot;
  useEffect(() => {
    if (read !== dot)
      void queryClient.invalidateQueries(
        { queryKey: sessionQueryKey },
        { cancelRefetch: false },
      );
  }, [read, dot, queryClient]);
  return overview;
}

/** 概览 with the switch as a pause left it, before it is read again. */
const withControl = (
  overview: AdminOverview | undefined,
  control: AdminSendControl,
) => {
  if (!overview) return undefined;
  const { runtime } = overview;
  const { blockers } = runtime.realPayments;
  return {
    ...overview,
    runtime: {
      ...runtime,
      sendControl: control,
      ...(!control.on && {
        realPayments: {
          allowed: false,
          blockers: blockers.includes("PLATFORM_CONTROL")
            ? blockers
            : [...blockers, "PLATFORM_CONTROL"],
        },
      }),
    },
  };
};

/**
 * 暂停付款 (07 §10). The answer is the switch as it now is: 概览 shows it at
 * once, as reading 概览 may fail while the site is in the very trouble it
 * was paused for, and then say that payments are on. 概览 is read again all
 * the same: one that got no answer may have gone through.
 */
export function usePausePayments(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (reason: string) =>
      readResponse<{ control: AdminSendControl }>(
        await fetch("/api/admin/real-payments/pause", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
          },
          body: JSON.stringify({ reason }),
          cache: "no-store",
        }),
      ),
    onSuccess: ({ control }) => {
      const queryKey = adminKey(identity, "overview");
      queryClient.setQueryData<AdminOverview>(
        queryKey,
        (overview) => withControl(overview, control),
        // The rest of it is as old as it was (useAdminWaiting compares).
        { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
      );
    },
    onSettled: (_, failure) => {
      void queryClient.invalidateQueries({
        queryKey: adminKey(identity, "audit"),
      });
      const read = queryClient.invalidateQueries({
        queryKey: adminKey(identity, "overview"),
      });
      return failure ? undefined : read;
    },
  });
}

/**
 * How many things wait on each page (the tabs' numbers): from the session,
 * there before the tabs are drawn, or from 概览's own read when that is the
 * newer. No request of its own.
 */
export function useAdminWaiting() {
  const session = useSession();
  const identity = useAdminIdentity();
  // Watched, not read: 概览 does the reading.
  const overview = useQuery({ ...overviewRead(identity), enabled: false });
  const read =
    overview.data?.waiting && overview.dataUpdatedAt > session.dataUpdatedAt
      ? overview.data.waiting
      : session.data?.user?.adminWaiting;
  return read ? adminWaitingCounts(read) : null;
}

type ListItems = {
  activities: AdminActivityListItem;
  users: AdminUserListItem;
  payments: AdminPaymentListItem;
  audit: AdminAuditEntry;
};

/**
 * One of the lists, 20 at a time, newest first. A new filter keeps the rows
 * on screen until its own first page is in (`isPlaceholderData`).
 */
export function useAdminList<K extends keyof ListItems>(
  kind: K,
  params: Record<string, string | undefined>,
) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    queryKey: adminKey(identity, kind, params),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readAdmin<AdminCursorList<ListItems[K]>>(
        kind,
        { ...params, cursor: pageParam ?? undefined },
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/**
 * One row's detail. `read: false` only uses what is cached (a filter's
 * name that the list rows already give).
 */
function useAdminDetail<T>(
  kind: "activities" | "users" | "payments",
  id: string | null,
  read = true,
) {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, kind, "detail", id),
    queryFn: ({ signal }) =>
      readAdmin<T>(`${kind}/${encodeURIComponent(id ?? "")}`, {}, signal),
    enabled: id !== null && read,
    retry: false,
  });
}

export const useAdminActivity = (id: string | null, read?: boolean) =>
  useAdminDetail<{ activity: AdminActivityDetail }>("activities", id, read);
export const useAdminUser = (id: string | null, read?: boolean) =>
  useAdminDetail<{ user: AdminUserDetail }>("users", id, read);
export const useAdminPayment = (id: string | null) =>
  useAdminDetail<AdminPaymentDetailResponse>("payments", id);

/**
 * 网站设置: the 口令 attempt intervals, with the latest changes; read
 * again whenever the window comes back (another admin may have saved).
 */
export function useRateLimits() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "rate-limits"),
    queryFn: ({ signal }) =>
      readAdmin<AttemptRateLimitsResponse>("rate-limits", {}, signal),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

/**
 * Saves the intervals against the version read (a 409 when someone saved
 * first), and makes the answer the page's data.
 */
export function useSaveRateLimits(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return async (input: UpdateAttemptRateLimitsInput) => {
    const saved = await readResponse<AttemptRateLimitsResponse>(
      await fetch("/api/admin/rate-limits", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify(input),
        cache: "no-store",
      }),
    );
    const queryKey = adminKey(identity, "rate-limits");
    // A read already on its way must not put the older version back.
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, saved);
  };
}

/**
 * 停用 a 代码判定红包 (07 §10): the one change an admin makes to someone
 * else's 红包. Its detail, the lists and 操作记录 read again after.
 */
export function useStopCode(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (activityId: string) => {
      await readResponse<{ status: "stopped" }>(
        await fetch(
          `/api/admin/activities/${encodeURIComponent(activityId)}/stop-code`,
          {
            method: "POST",
            headers: { "X-CSRF-Token": csrfToken },
            cache: "no-store",
          },
        ),
      );
      // 判定器's 用量 lists the 红包 as 进行中 until read again.
      for (const rest of [
        ["activities"],
        ["audit"],
        ["overview"],
        ["judge", "usage"],
      ])
        void queryClient.invalidateQueries({
          queryKey: adminKey(identity, ...rest),
        });
    },
  });
}

/**
 * 站长停用打赏卡 (docs/tip-design.md §12): with why, which its owner reads;
 * they cannot start it again.
 */
export function useStopTipCard(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ code, reason }: { code: string; reason: string }) => {
      await readResponse<{ stopped: true }>(
        await fetch(`/api/admin/tip-cards/${encodeURIComponent(code)}/stop`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
          },
          body: JSON.stringify({ reason }),
          cache: "no-store",
        }),
      );
      for (const rest of [["users"], ["user"], ["audit"]])
        void queryClient.invalidateQueries({
          queryKey: adminKey(identity, ...rest),
        });
    },
  });
}

/** 停用附带网页 (docs/attached-page-design.md §1): for good. */
export function useStopPage(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (activityId: string) => {
      await readResponse<{ stopped: true }>(
        await fetch(
          `/api/admin/activities/${encodeURIComponent(activityId)}/stop-page`,
          {
            method: "POST",
            headers: { "X-CSRF-Token": csrfToken },
            cache: "no-store",
          },
        ),
      );
      for (const rest of [["activities"], ["audit"]])
        void queryClient.invalidateQueries({
          queryKey: adminKey(identity, ...rest),
        });
    },
  });
}

/**
 * 判定器's 用量 (07 §10): today and this month (UTC days, as billed), the
 * last 30 days, and this month's top people and 红包.
 */
export function useJudgeUsage() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "judge", "usage"),
    queryFn: ({ signal }) =>
      readAdmin<AdminJudgeUsage>("judge/usage", {}, signal),
    retry: false,
  });
}

export type ShareQuotaSettingsResponse = {
  settings: ShareQuotaSettings;
  recentChanges: ShareQuotaSettingChange[];
};

/** 发放份数's settings (docs/send-quota-design.md §6). */
export function useShareQuotaSettings() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "share-quota", "settings"),
    queryFn: ({ signal }) =>
      readAdmin<ShareQuotaSettingsResponse>("share-quota/settings", {}, signal),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

export function useSaveShareQuotaSettings(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateShareQuotaSettingsInput) =>
      readResponse<{ settings: ShareQuotaSettings }>(
        await fetch("/api/admin/share-quota/settings", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
          },
          body: JSON.stringify(input),
          cache: "no-store",
        }),
      ),
    // Saved, or someone saved first, or no answer: what is saved now.
    onSettled: () =>
      Promise.all(
        [["share-quota", "settings"], ["audit"]].map((rest) =>
          queryClient.invalidateQueries({
            queryKey: adminKey(identity, ...rest),
          }),
        ),
      ),
  });
}

export type JudgeSettingsResponse = {
  settings: JudgeSettings;
  recentChanges: JudgeSettingChange[];
};

/** 判定器设置, read again whenever the window comes back, as 网站设置's. */
export function useJudgeSettings() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "judge", "settings"),
    queryFn: ({ signal }) =>
      readAdmin<JudgeSettingsResponse>("judge/settings", {}, signal),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

/**
 * Saving 判定器设置 against the version read (a 409 when someone saved
 * first), as the intervals are saved: `check` reads what is saved now, and
 * `adopt` makes it the page's data. A save also has 用量 (its 上限) and
 * 操作记录 read again.
 */
export function useSaveJudgeSettings(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  const queryKey = adminKey(identity, "judge", "settings");
  const adopt = async (fresh: JudgeSettingsResponse) => {
    // A read already on its way must not put the older version back.
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, fresh);
  };
  const others = () => {
    for (const rest of [["judge", "usage"], ["audit"]])
      void queryClient.invalidateQueries({
        queryKey: adminKey(identity, ...rest),
      });
  };
  return {
    run: async (input: UpdateJudgeSettingsInput) => {
      const { settings } = await readResponse<{ settings: JudgeSettings }>(
        await fetch("/api/admin/judge/settings", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
          },
          body: JSON.stringify(input),
          cache: "no-store",
        }),
      );
      // The new version now; who saved it comes with the next read.
      const current = queryClient.getQueryData<JudgeSettingsResponse>(queryKey);
      await adopt({ settings, recentChanges: current?.recentChanges ?? [] });
      void queryClient.invalidateQueries({ queryKey });
      others();
      return settings;
    },
    check: () =>
      readAdmin<JudgeSettingsResponse>(
        "judge/settings",
        {},
        new AbortController().signal,
      ).catch(() => null),
    adopt: async (fresh: JudgeSettingsResponse) => {
      await adopt(fresh);
      others();
    },
  };
}

/** 判定器广场's 精选 and 已撤下 (docs/judge-square-design.md §15.4). */
export function useJudgeCuration() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "judge", "curation"),
    queryFn: ({ signal }) =>
      readAdmin<AdminJudgeCuration>("judge/curation", {}, signal),
    retry: false,
  });
}

export type JudgeCurationAction =
  /** Pinned at `n`; without it, on its author's newest by itself. */
  | { kind: "feature"; judgeId: string; n?: number }
  | { kind: "move"; judgeId: string; move: "up" | "down" }
  | { kind: "pin"; judgeId: string; n: number }
  | { kind: "follow"; judgeId: string }
  | { kind: "unfeature"; judgeId: string }
  | { kind: "takeDown"; judgeId: string; reason: string }
  | { kind: "restore"; judgeId: string };

/**
 * 精选's changes, 撤下 and 恢复: the list read again (an answer carries it
 * for 精选), 操作记录 and the 广场's own reads with it.
 */
export function useJudgeCurationWrites() {
  const identity = useAdminIdentity();
  const { csrfToken } = useIdentity();
  const queryClient = useQueryClient();
  const queryKey = adminKey(identity, "judge", "curation");
  return useMutation({
    mutationFn: async (action: JudgeCurationAction) => {
      const id = encodeURIComponent(action.judgeId);
      const [method, path, body] =
        action.kind === "feature"
          ? ["POST", "judge/features", { judgeId: action.judgeId, n: action.n }]
          : action.kind === "move"
            ? ["PUT", `judge/features/${id}`, { move: action.move }]
            : action.kind === "pin"
              ? ["PUT", `judge/features/${id}`, { n: action.n }]
              : action.kind === "follow"
                ? ["PUT", `judge/features/${id}`, { follow: true }]
                : action.kind === "unfeature"
                  ? ["DELETE", `judge/features/${id}`, undefined]
                  : action.kind === "takeDown"
                    ? [
                        "POST",
                        `judges/${id}/take-down`,
                        { reason: action.reason },
                      ]
                    : ["POST", `judges/${id}/restore`, undefined];
      return readResponse<AdminJudgeCuration | { ok: true }>(
        await fetch(`/api/admin/${path}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken ?? "",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          cache: "no-store",
        }),
      );
    },
    // Done once what shows it is read again: a dialog closes on the page
    // as it now is, a row moves when the list has.
    onSuccess: async (answer) => {
      void queryClient.invalidateQueries({
        queryKey: adminKey(identity, "audit"),
      });
      // 精选's answers are the list as it now is: not read a second time, nor
      // put back by a read of before it that is still on its way (刷新).
      if ("features" in answer) {
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData(queryKey, answer);
      }
      await Promise.all([
        ...("features" in answer
          ? []
          : [queryClient.invalidateQueries({ queryKey })]),
        queryClient.invalidateQueries({ queryKey: ["judge-square"] }),
      ]);
    },
  });
}

/** 判定器's 后端 (docs/judge-hooks-design.md §3): in use, and stopped. */
export function useAdminJudgeBackends() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: adminKey(identity, "judge", "backends"),
    queryFn: ({ signal }) =>
      readAdmin<AdminJudgeBackends>("judge/backends", {}, signal),
    retry: false,
  });
}

export type JudgeBackendAction =
  | { kind: "stop"; stop: AdminJudgeBackendStop }
  /** The 红包 that use one stopped without them. */
  | { kind: "stopHongbao"; id: string }
  | { kind: "lift"; id: string };

/**
 * 停用, 停用红包 and 恢复: each answers the lists as they now are. The 红包
 * stop one after another behind it, so 红包 and 概览 are read again too.
 */
export function useAdminJudgeBackendWrites() {
  const identity = useAdminIdentity();
  const { csrfToken } = useIdentity();
  const queryClient = useQueryClient();
  const queryKey = adminKey(identity, "judge", "backends");
  return useMutation({
    mutationFn: async (action: JudgeBackendAction) => {
      const path =
        action.kind === "stop"
          ? "judge/backends"
          : `judge/backends/${encodeURIComponent(action.id)}/${action.kind === "lift" ? "lift" : "stop-hongbao"}`;
      return readResponse<AdminJudgeBackends>(
        await fetch(`/api/admin/${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken ?? "",
          },
          ...(action.kind === "stop"
            ? { body: JSON.stringify(action.stop) }
            : {}),
          cache: "no-store",
        }),
      );
    },
    onSuccess: async (answer) => {
      for (const rest of [
        ["audit"],
        ["activities"],
        ["overview"],
        ["judge", "usage"],
      ])
        void queryClient.invalidateQueries({
          queryKey: adminKey(identity, ...rest),
        });
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, answer);
    },
    // Changed by someone else meanwhile: what it now is.
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
}
