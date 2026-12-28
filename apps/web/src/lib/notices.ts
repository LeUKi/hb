// 私信通知 (docs/notification-design.md §4): someone's switches, what was
// sent to them and their 微通知; and the two reminders that set those aside,
// 开放时通知我 on a timed 红包 and 红包广场's 有新红包时通知我. Each flips at
// once and goes back if it was not saved.
import type {
  MiniReservedFor,
  MiniSettings,
  NoticeAdminStats,
  NoticeCategory,
  NoticePace,
  NoticeSettingsView,
  OpeningWatchView,
  SquareWatchView,
  UpdateMiniSettingsInput,
  UpdateNoticePaceInput,
} from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import {
  type QueryClient,
  type QueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { readResponse } from "./activities";
import { askForNotices } from "./notice-short";
import { useIdentity } from "./session";

/**
 * The 通知我 words, kept in one place: 微通知 are counted in 条, 预留 for
 * something and 退回 from it (docs/notification-design.md §3.1).
 */
export const watchWords = {
  square: "有新红包时通知我",
  squareOn: (count: number) =>
    `已预留 ${formatCount(count)} 条，每个新红包用 1 条`,
  squareMore: "再加 1 条",
  /** Set before 微通知. */
  squareOnce: "已设提醒，下一个红包开放时私信你",
  opening: "开放时通知我",
  openingOn: "已预留 1 条，开放时私信你",
  openingOnce: "已设提醒，开放时私信你",
  cancel: "取消",
  release: "退回",
  /** After the number: “12 人在等新红包”. */
  waiting: "人在等新红包",
  squareJoin: (count: number) =>
    `现在有 ${formatCount(count)} 人在等新红包的通知，开放后能领的人会收到私信。`,
  failed: "没有保存，请稍后再试。",
};

export const noticeKeys = {
  settings: (userId: string) => ["notices", userId, "settings"] as const,
  opening: (activityId: string, userId: string | null) =>
    ["notices", userId ?? "guest", "opening", activityId] as const,
  square: (userId: string | null) =>
    ["notices", userId ?? "guest", "square"] as const,
  admin: ["notices", "admin"] as const,
  pace: ["notices", "admin", "pace"] as const,
  mini: ["notices", "admin", "mini"] as const,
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

function usePut(method: "PUT" | "PATCH" | "POST" = "PUT") {
  const { csrfToken } = useIdentity();
  return async <T>(path: string, body: unknown) =>
    readResponse<T>(
      await fetch(`/api/${path}`, {
        method,
        credentials: "same-origin",
        headers: {
          "X-CSRF-Token": csrfToken ?? "",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
}

export function useNoticeSettings() {
  const { user } = useIdentity();
  return useQuery({
    queryKey: noticeKeys.settings(user?.id ?? ""),
    enabled: Boolean(user),
    // Back from the 社区小程序, where 微通知 are added.
    refetchOnWindowFocus: "always",
    queryFn: ({ signal }) =>
      get<NoticeSettingsView>("me/notifications", signal),
  });
}

export function useSetNoticeSwitch() {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const key = noticeKeys.settings(user?.id ?? "");
  return useMutation({
    mutationFn: (input: { category: NoticeCategory; enabled: boolean }) =>
      put<NoticeSettingsView>(
        `me/notifications/${encodeURIComponent(input.category)}`,
        { enabled: input.enabled },
      ),
    onMutate: ({ category, enabled }) => {
      const before = queryClient.getQueryData<NoticeSettingsView>(key);
      if (before)
        queryClient.setQueryData<NoticeSettingsView>(key, {
          ...before,
          switches: { ...before.switches, [category]: enabled },
        });
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) queryClient.setQueryData(key, context.before);
    },
    onSuccess: (view) => queryClient.setQueryData(key, view),
  });
}

/** 微通知 moved: what else shows someone's count is read again. */
const moved = (
  queryClient: QueryClient,
  userId: string | undefined,
  saved: QueryKey,
) =>
  queryClient.invalidateQueries({
    queryKey: ["notices", userId],
    predicate: ({ queryKey }) => queryKey.join() !== saved.join(),
  });

/** 退回: what was set aside for this is 可用 again. */
export function useReleaseNotices() {
  const { user } = useIdentity();
  const post = usePut("POST");
  const queryClient = useQueryClient();
  const key = noticeKeys.settings(user?.id ?? "");
  return useMutation({
    mutationFn: (what: MiniReservedFor) =>
      post<NoticeSettingsView>("me/notifications/release", { for: what }),
    onSuccess: (view) => {
      queryClient.setQueryData(key, view);
      void moved(queryClient, user?.id, key);
    },
  });
}

/**
 * 开放时通知我 on a timed 红包: null when this viewer cannot use it. `live`:
 * read again each time they come back to this page.
 */
export function useOpeningWatch(
  activityId: string,
  enabled: boolean,
  live = false,
) {
  const { user } = useIdentity();
  return useQuery({
    queryKey: noticeKeys.opening(activityId, user?.id ?? null),
    enabled: enabled && Boolean(user),
    refetchOnWindowFocus: live ? "always" : false,
    queryFn: ({ signal }) =>
      get<OpeningWatchView>(
        `activities/${encodeURIComponent(activityId)}/opening-watch`,
        signal,
      ),
  });
}

export function useSetOpeningWatch(activityId: string) {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const key = noticeKeys.opening(activityId, user?.id ?? null);
  return useMutation({
    mutationFn: (watching: boolean) =>
      put<OpeningWatchView>(
        `activities/${encodeURIComponent(activityId)}/opening-watch`,
        { reserved: Number(watching) },
      ),
    onMutate: (watching) => {
      const before = queryClient.getQueryData<OpeningWatchView>(key);
      const mine = before?.openingWatch;
      // None to set aside: the server's answer opens the way to add one.
      if (mine && (!watching || mine.fit > 0)) {
        const change = Number(watching) - mine.reserved;
        queryClient.setQueryData<OpeningWatchView>(key, {
          openingWatch: {
            watching,
            reserved: Number(watching),
            free: mine.free - change,
            fit: mine.fit - change,
          },
        });
      }
      return { before };
    },
    onError: (_error, _watching, context) => {
      if (context?.before) queryClient.setQueryData(key, context.before);
    },
    onSuccess: (view) => {
      queryClient.setQueryData(key, view);
      if (view.short) askForNotices({ activityId, reserved: 1 });
      else void moved(queryClient, user?.id, key);
    },
  });
}

/** 红包广场's 有新红包时通知我: null when this viewer cannot use it. */
export function useSquareWatch(enabled = true, live = false) {
  const { user, ready } = useIdentity();
  return useQuery({
    queryKey: noticeKeys.square(user?.id ?? null),
    // Guests see how many, too.
    enabled: enabled && ready,
    refetchOnWindowFocus: live ? "always" : false,
    queryFn: ({ signal }) => get<SquareWatchView>("square/watch", signal),
  });
}

/** This many 微通知 set aside for 红包广场 in all; 0 calls it off. */
export function useSetSquareWatch() {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const key = noticeKeys.square(user?.id ?? null);
  return useMutation({
    mutationFn: (reserved: number) =>
      put<SquareWatchView>("square/watch", { reserved }),
    onMutate: (reserved) => {
      const before = queryClient.getQueryData<SquareWatchView>(key);
      const mine = before?.squareWatch;
      const more = reserved - (mine?.reserved ?? 0);
      // Too few to set aside: the server's answer opens the way to add some.
      if (before && mine && more <= mine.free) {
        const watching = reserved > 0;
        queryClient.setQueryData<SquareWatchView>(key, {
          squareWatch: { watching, reserved, free: mine.free - more },
          waiting: Math.max(
            0,
            before.waiting + Number(watching) - Number(mine.watching),
          ),
        });
      }
      return { before };
    },
    onError: (_error, _reserved, context) => {
      if (context?.before) queryClient.setQueryData(key, context.before);
    },
    onSuccess: (view, reserved) => {
      queryClient.setQueryData(key, view);
      if (view.short) askForNotices({ activityId: null, reserved });
      else void moved(queryClient, user?.id, key);
    },
  });
}

export function useNoticeAdmin(enabled: boolean) {
  return useQuery({
    queryKey: noticeKeys.admin,
    enabled,
    queryFn: ({ signal }) =>
      get<NoticeAdminStats>("admin/notifications", signal),
  });
}

/** 私信通知's pace and allowances (网站管理 → 设置). */
export function useNoticePace() {
  return useQuery({
    queryKey: noticeKeys.pace,
    queryFn: ({ signal }) =>
      get<{ pace: NoticePace }>("admin/notifications/pace", signal),
  });
}

export function useSaveNoticePace() {
  const patch = usePut("PATCH");
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateNoticePaceInput) =>
      patch<{ pace: NoticePace }>("admin/notifications/pace", input),
    onSuccess: (view) => queryClient.setQueryData(noticeKeys.pace, view),
    // Someone saved first: read what is saved now.
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: noticeKeys.pace }),
  });
}

/** 社区小程序's 微通知 and 公告 (网站管理 → 设置). */
export function useMiniSettings() {
  return useQuery({
    queryKey: noticeKeys.mini,
    queryFn: ({ signal }) =>
      get<{ settings: MiniSettings }>("admin/mini", signal),
  });
}

export function useSaveMiniSettings() {
  const patch = usePut("PATCH");
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMiniSettingsInput) =>
      patch<{ settings: MiniSettings }>("admin/mini", input),
    onSuccess: (view) => queryClient.setQueryData(noticeKeys.mini, view),
    // Someone saved first: read what is saved now.
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: noticeKeys.mini }),
  });
}
