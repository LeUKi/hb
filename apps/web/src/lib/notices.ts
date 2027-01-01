// 私信通知 (docs/notification-design.md §4): someone's switches, what was
// sent to them and their 微通知; and the two reminders that set those aside,
// 开放时通知我 on a timed 红包 and 红包广场's 有新红包时通知我. A switch flips
// at once and goes back if it was not saved; what counts 微通知 says 正在…
// until the server has counted.
import type {
  JudgeNoticesView,
  MiniReservedFor,
  MiniSettings,
  NoticeAdminStats,
  NoticeCategory,
  NoticePace,
  NoticeSettingsView,
  OpeningWatchView,
  RemindersView,
  SquareWatchView,
  UpdateMiniSettingsInput,
  UpdateNoticePaceInput,
} from "@hb/contracts";
import {
  formatCount,
  JUDGE_NOTICES_MAX,
  judgeNoticesFit,
  MINI_SQUARE_MAX,
} from "@hb/contracts";
import {
  type QueryClient,
  type QueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useStore } from "jotai";
import { useEffect, useRef } from "react";
import { ActivityRequestError, readResponse } from "./activities";
import { askJudgeNotices, endJudgeNotices } from "./judge-notices";
import { askForNotices } from "./notice-short";
import {
  notReminded,
  notReserved,
  type PageRemindResult,
  type PageReserveResult,
} from "./page-submit";
import { useIdentity } from "./session";

/**
 * The 通知我 words, kept in one place: 微通知 are counted in 条, 预留 for
 * something, and 可用 again once that is called off (docs/notification-
 * design.md §3.1).
 */
export const watchWords = {
  square: "有新红包时通知我",
  squareOff: "每个新红包用 1 条微通知",
  squareOn: (count: number) =>
    `已预留 ${formatCount(count)} 条，每个新红包用 1 条`,
  squareMore: "再加 1 条",
  squareMost: `最多预留 ${MINI_SQUARE_MAX} 条，用掉一些后才能再加。`,
  /** Set before 微通知. */
  squareOnce: "已设提醒，下一个红包开放时私信你",
  opening: "开放时通知我",
  openingOn: "已预留 1 条，开放时私信你",
  openingOnce: "已设提醒，开放时私信你",
  /** After the number: “12 人会收到开放通知”. */
  openingWaiting: "人会收到开放通知",
  cancel: "取消",
  release: "取消预留",
  saving: "正在预留…",
  releasing: "正在取消…",
  released: (count: number) =>
    count > 0 ? `已取消，${formatCount(count)} 条恢复可用` : "已取消",
  /** After the number: “12 人在等新红包”. */
  waiting: "人在等新红包",
  squareJoin: (count: number) =>
    `现在有 ${formatCount(count)} 人在等新红包的通知，开放后能领的人会收到私信。`,
  failed: "没有保存，请稍后再试。",
  /** 判定器微通知 (docs/judge-wake-design.md §4), before they take part. */
  judge: (count: number) =>
    `参加要先预留 ${formatCount(count)} 条微通知，有新消息时私信你，每次用 1 条`,
  /**
   * Judged there already, with none left set aside. Whether the next time
   * has anything for them is the code's to say (one who is out, say), so
   * nothing is promised.
   */
  judgeNone: "没有预留微通知，有新消息时不会私信你",
  judgeOn: (count: number) =>
    count >= JUDGE_NOTICES_MAX
      ? `已预留 ${formatCount(count)} 条，最多这么多，每条新消息用 1 条`
      : `已预留 ${formatCount(count)} 条，有新消息时私信你，每次用 1 条`,
  judgeOne: "预留 1 条",
  judgeMore: "再加 1 条",
  /**
   * Before setting them aside: what for, and what comes of not doing so.
   * `kept`: its 附带网页 asked (hb.reserve()) and they take part already,
   * with this many; else it is their first submission.
   */
  judgeAsk: (count: number, kept: number | undefined, short: boolean) =>
    `这个红包有新消息时私信你，每次用 1 条。${
      kept === undefined
        ? short
          ? `参加要预留 ${formatCount(count)} 条，不够就不能参加。`
          : "不预留就不能参加。"
        : kept
          ? `加上已预留的 ${formatCount(kept)} 条，一共 ${formatCount(count)} 条。不加也能接着玩，只是用完后就收不到私信了。`
          : "不预留也能接着玩，只是收不到私信。"
    }`,
  /**
   * Of the reminders a 红包 offers them (docs/judge-hooks-design.md §5), those
   * listed under it: `count` with them on beside those that are, `kept` set
   * aside for them; with too few, how many of theirs do and are `missing`.
   */
  remind: (
    count: number,
    kept: number,
    short: { free: number; missing: number } | null,
  ) =>
    `到时间私信你，每条提醒用 1 条微通知。${
      kept || short
        ? `打开后共 ${formatCount(count)} 条提醒，${[
            kept && `已预留 ${formatCount(kept)} 条`,
            short?.free && `你有 ${formatCount(short.free)} 条可用`,
            short && `还差 ${formatCount(short.missing)} 条`,
          ]
            .filter(Boolean)
            .join("，")}。`
        : ""
    }`,
};

export const noticeKeys = {
  settings: (userId: string) => ["notices", userId, "settings"] as const,
  opening: (activityId: string, userId: string | null) =>
    ["notices", userId ?? "guest", "opening", activityId] as const,
  judge: (activityId: string, userId: string | null) =>
    ["notices", userId ?? "guest", "judge", activityId] as const,
  reminder: (activityId: string, userId: string | null, keys: string[]) =>
    ["notices", userId ?? "guest", "reminder", activityId, ...keys] as const,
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

/**
 * How a count is kept up with 微通知 added in the 社区小程序: read again each
 * time they come back to this page (`back`), and while it is on screen too,
 * as the app may be open beside it or on their phone (`beside`).
 */
type Live = "back" | "beside";
const live = (how?: Live) => ({
  refetchOnWindowFocus: how ? ("always" as const) : false,
  refetchInterval: how === "beside" ? 5_000 : (false as const),
});

/**
 * The 小程序 opens in a small window (small-window.ts), and this page is in
 * sight all along: back from it, only the window's focus says so.
 */
function useReadOnBack(
  on: boolean,
  refetch: (options: { cancelRefetch: boolean }) => unknown,
) {
  const read = useRef(refetch);
  read.current = refetch;
  useEffect(() => {
    if (!on) return;
    const back = () => void read.current({ cancelRefetch: false });
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [on]);
}

export function useNoticeSettings() {
  const { user } = useIdentity();
  const query = useQuery({
    queryKey: noticeKeys.settings(user?.id ?? ""),
    enabled: Boolean(user),
    ...live("back"),
    queryFn: ({ signal }) =>
      get<NoticeSettingsView>("me/notifications", signal),
  });
  useReadOnBack(Boolean(user), query.refetch);
  return query;
}

const judgeNoticesPath = (activityId: string) =>
  `activities/${encodeURIComponent(activityId)}/judge-notices`;

/**
 * What this 红包's 判定器 asks them to set aside before their first
 * submission (docs/judge-wake-design.md §4), or once judged there what they
 * have for its next time (`next`), counted again as they add some.
 */
export function useJudgeNotices(
  activityId: string,
  enabled: boolean,
  how: Live = "beside",
) {
  const { user } = useIdentity();
  const on = enabled && Boolean(user);
  const query = useQuery({
    queryKey: noticeKeys.judge(activityId, user?.id ?? null),
    queryFn: ({ signal }) =>
      get<JudgeNoticesView>(judgeNoticesPath(activityId), signal),
    enabled: on,
    staleTime: 0,
    ...live(how),
  });
  useReadOnBack(on, query.refetch);
  return query;
}

/**
 * This many 微通知 set aside in all for the times to come of a 判定器 they are
 * playing, or one more than there are by now (its messages use them up).
 */
export function useSetJudgeNotice(activityId: string) {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const key = noticeKeys.judge(activityId, user?.id ?? null);
  return useMutation({
    mutationFn: async (wanted: number | "more") => {
      const path = judgeNoticesPath(activityId);
      const reserved =
        wanted === "more"
          ? Math.min(
              ((await get<JudgeNoticesView>(path)).next?.reserved ?? 0) + 1,
              JUDGE_NOTICES_MAX,
            )
          : wanted;
      return { ...(await put<JudgeNoticesView>(path, { reserved })), reserved };
    },
    onSuccess: async ({ reserved, ...view }) => {
      await moved(queryClient, user?.id, key, view);
      // Too few to set aside: the way to add some.
      if (view.short) askForNotices({ activityId, judge: true, reserved });
    },
  });
}

/**
 * hb.reserve() (docs/judge-wake-design.md §4): a 附带网页 asks for `count`
 * set aside in all. As many already, nothing is asked; else they agree in
 * JudgeNoticesDialog, or add the ones missing in the 小程序 first. Closed,
 * nothing is set aside. It comes with the press, on what was last read of
 * theirs, while that is read again (2026-12-29: half a second of nothing,
 * and they pressed again).
 */
export function useReserveForPage() {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const store = useStore();
  return async (
    activityId: string,
    count: number,
  ): Promise<PageReserveResult> => {
    if (!user) return notReserved("login");
    const path = judgeNoticesPath(activityId);
    const key = noticeKeys.judge(activityId, user.id);
    try {
      const reading = get<JudgeNoticesView>(path);
      const had = queryClient.getQueryData<JudgeNoticesView>(key)?.next;
      const first = await (had && had.reserved < count
        ? Promise.race([
            reading,
            askJudgeNotices(store, {
              activityId,
              need: count,
              usable: count,
              missing: 0,
              kept: had.reserved,
              reading: true,
            }),
          ])
        : reading);
      // Closed before it was read.
      if (typeof first === "boolean") {
        reading.catch(() => {});
        return notReserved("notices");
      }
      let view = first;
      let failed = false;
      for (;;) {
        const { next } = view;
        if (!next)
          return notReserved(view.judgeNotices ? "not_joined" : "unavailable");
        await moved(queryClient, user.id, key, view);
        if (next.reserved >= count)
          return { reserved: true, notices: next.reserved };
        const usable = next.reserved + judgeNoticesFit(next, count);
        const agreed = await askJudgeNotices(store, {
          activityId,
          need: count,
          usable,
          missing: Math.max(0, count - usable),
          kept: next.reserved,
          ...(failed && { error: watchWords.failed }),
        });
        if (!agreed) return notReserved("notices");
        try {
          view = await put<JudgeNoticesView>(path, { reserved: count });
          failed = false;
        } catch (error) {
          if (error instanceof ActivityRequestError && error.status < 500)
            throw error;
          failed = true;
        }
      }
    } catch (error) {
      if (!(error instanceof ActivityRequestError))
        return notReserved("error", "没有连上红包站，请稍后再试");
      return error.status === 401
        ? notReserved("login")
        : error.code === "JUDGE_NOTICES_UNAVAILABLE"
          ? notReserved("unavailable")
          : notReserved("error", error.message);
    } finally {
      endJudgeNotices(store);
    }
  };
}

const remindersPath = (activityId: string) =>
  `activities/${encodeURIComponent(activityId)}/reminders`;

/** The reminders this 红包 offers them (hb.reminders()), as of now. */
export const readReminders = async (activityId: string) =>
  (await get<RemindersView>(remindersPath(activityId))).reminders;

/** Where they stand with turning these on, counted again as they add some. */
export function useReminderNotices(
  activityId: string,
  keys: string[],
  enabled: boolean,
) {
  const { user } = useIdentity();
  const on = enabled && Boolean(user);
  const query = useQuery({
    queryKey: noticeKeys.reminder(activityId, user?.id ?? null, keys),
    queryFn: ({ signal }) =>
      get<RemindersView>(
        `${remindersPath(activityId)}?${new URLSearchParams(keys.map((key) => ["key", key]))}`,
        signal,
      ),
    enabled: on,
    staleTime: 0,
    ...live("beside"),
  });
  useReadOnBack(on, query.refetch);
  return query;
}

/**
 * hb.remind() (docs/judge-hooks-design.md §5): a 附带网页 turns one or some
 * of their reminders on or off. On takes a 微通知 for each: with too few set
 * aside, they agree in JudgeNoticesDialog once for all of them, or add the
 * ones missing in the 小程序 first.
 */
export function useRemindForPage() {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const store = useStore();
  return async (
    activityId: string,
    keys: string[],
    on: boolean,
  ): Promise<PageRemindResult> => {
    if (!user) return notReminded("login");
    let failed = false;
    let last: { need: number; missing: number; usable: number } | null = null;
    let list: { key: string; title: string; at: number }[] = [];
    /** How far this clock is ahead of the site's. */
    let ahead = 0;
    /** Those to turn on: of several, the first alone if they choose so. */
    let asked = keys;
    /** How many would have been on with all of them. */
    let whole = 0;
    try {
      for (;;) {
        let view: RemindersView | null = null;
        try {
          view = await put<RemindersView>(remindersPath(activityId), {
            keys: asked,
            on,
            ...(last && { reserve: true }),
          });
        } catch (error) {
          // Agreed to already: asked again in the dialog, not given up on.
          if (
            !last ||
            (error instanceof ActivityRequestError && error.status < 500)
          )
            throw error;
          failed = true;
        }
        const next = view?.next;
        if (view && (!on || !next)) {
          void queryClient.invalidateQueries({
            queryKey: ["notices", user.id],
          });
          const left =
            whole - view.reminders.filter((reminder) => reminder.on).length;
          return { saved: true, on, ...(left > 0 && { missing: left }) };
        }
        const need: number = view?.need ?? last?.need ?? 1;
        const kept: number = next?.reserved ?? need - (last?.missing ?? 1);
        const usable: number = next ? kept + next.fit : (last?.usable ?? need);
        last = { need, missing: need - kept, usable };
        if (view) {
          list = view.reminders
            .filter((one) => !one.on && asked.includes(one.key))
            .map(({ key, title, at }) => ({ key, title, at }));
          ahead = view.now ? Date.now() - view.now : 0;
        }
        const agreed = await askJudgeNotices(store, {
          activityId,
          need,
          usable,
          missing: Math.max(0, need - usable),
          kept,
          reminder: {
            keys: asked,
            list,
            able: view?.able ?? 0,
            first: (count) => {
              // Not one that came due while the dialog was open.
              const now = Date.now() - ahead;
              const coming = list.filter(({ at }) => at > now);
              whole = Math.max(whole, need - (list.length - coming.length));
              asked = (coming.length > 0 ? coming : list)
                .slice(0, count)
                .map(({ key }) => key);
            },
          },
          ...(failed && { error: watchWords.failed }),
        });
        failed = false;
        if (!agreed) return notReminded("notices", { missing: last.missing });
      }
    } catch (error) {
      if (!(error instanceof ActivityRequestError))
        return notReminded("error", {
          message: "没有连上红包站，请稍后再试",
        });
      return error.status === 401
        ? notReminded("login")
        : error.code === "REMINDER_NOT_FOUND"
          ? notReminded("gone")
          : notReminded(
              error.code === "REMINDER_UNAVAILABLE" ? "unavailable" : "error",
              { message: error.message },
            );
    } finally {
      endJudgeNotices(store);
    }
  };
}

/** One of theirs on /notifications: off, or on again before it is read anew. */
export function useSetReminder() {
  const put = usePut();
  const { user } = useIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      activityId,
      key,
      on,
    }: {
      activityId: string;
      key: string;
      on: boolean;
    }) => {
      const view = await put<RemindersView>(remindersPath(activityId), {
        keys: [key],
        on,
        ...(on && { reserve: true }),
      });
      if (on && view.next) throw new Error("NOTICES_SHORT");
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["notices", user?.id],
        predicate: ({ queryKey }) =>
          queryKey.join() !== noticeKeys.settings(user?.id ?? "").join(),
      });
    },
  });
}

export function useSetNoticeSwitch() {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const key = noticeKeys.settings(user?.id ?? "");
  const saving = [...key, "switch"];
  const show = (category: NoticeCategory, enabled: boolean) =>
    queryClient.setQueryData<NoticeSettingsView>(
      key,
      (view) =>
        view && {
          ...view,
          switches: { ...view.switches, [category]: enabled },
        },
    );
  // One saved after another, so the last to answer knows of them all; the
  // others leave what is shown alone.
  const last = () => queryClient.isMutating({ mutationKey: saving }) === 1;
  return useMutation({
    mutationKey: saving,
    scope: { id: saving.join() },
    mutationFn: (input: { category: NoticeCategory; enabled: boolean }) =>
      put<NoticeSettingsView>(
        `me/notifications/${encodeURIComponent(input.category)}`,
        { enabled: input.enabled },
      ),
    onMutate: async ({ category, enabled }) => {
      // Back from the small window by this very press: read before it is
      // saved, the old switch would show over it.
      await queryClient.cancelQueries({ queryKey: key });
      show(category, enabled);
    },
    onError: (_error, { category, enabled }) => {
      show(category, !enabled);
      if (last()) void queryClient.invalidateQueries({ queryKey: key });
    },
    onSuccess: async (view) => {
      if (!last()) return;
      await queryClient.cancelQueries({ queryKey: key });
      // 取消预留 may have been answered since this was: the count stays.
      queryClient.setQueryData<NoticeSettingsView>(key, (now) => ({
        ...view,
        ...(now && { mini: now.mini }),
      }));
      // And is read again: more may have been added in the 小程序, and that
      // read called off by the press.
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

/**
 * 微通知 moved, and this is what was answered: a count read before that
 * never shows over it, and what else shows their count is read again.
 */
async function moved(
  queryClient: QueryClient,
  userId: string | undefined,
  key: QueryKey,
  view:
    | NoticeSettingsView
    | OpeningWatchView
    | SquareWatchView
    | JudgeNoticesView,
) {
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData(key, view);
  if (!("short" in view && view.short))
    void queryClient.invalidateQueries({
      queryKey: ["notices", userId],
      predicate: ({ queryKey }) => queryKey.join() !== key.join(),
    });
}

/** 取消预留: what was set aside for this is 可用 again. */
export function useReleaseNotices() {
  const { user } = useIdentity();
  const post = usePut("POST");
  const queryClient = useQueryClient();
  const key = noticeKeys.settings(user?.id ?? "");
  return useMutation({
    mutationFn: (what: MiniReservedFor) =>
      post<NoticeSettingsView>("me/notifications/release", { for: what }),
    onSuccess: (view) => {
      // A switch pressed meanwhile stays as it is shown: its own answer, or
      // its error, is still to come.
      const now = queryClient.getQueryData<NoticeSettingsView>(key);
      return moved(queryClient, user?.id, key, {
        ...view,
        ...(now && { switches: now.switches }),
      });
    },
  });
}

/** 开放时通知我 on a timed 红包 (null when they cannot use it), and how many. */
export function useOpeningWatch(
  activityId: string,
  enabled: boolean,
  how?: Live,
) {
  const { user, ready } = useIdentity();
  const on = enabled && ready;
  const query = useQuery({
    queryKey: noticeKeys.opening(activityId, user?.id ?? null),
    // Guests and its sender see how many, too.
    enabled: on,
    ...live(how),
    queryFn: ({ signal }) =>
      get<OpeningWatchView>(
        `activities/${encodeURIComponent(activityId)}/opening-watch`,
        signal,
      ),
  });
  useReadOnBack(on && how !== undefined, query.refetch);
  return query;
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
    onSuccess: async (view) => {
      await moved(queryClient, user?.id, key, view);
      // None to set aside: the way to add one.
      if (view.short) askForNotices({ activityId, reserved: 1 });
    },
  });
}

/** 红包广场's 有新红包时通知我: null when this viewer cannot use it. */
export function useSquareWatch(enabled = true, how?: Live) {
  const { user, ready } = useIdentity();
  const on = enabled && ready;
  const query = useQuery({
    queryKey: noticeKeys.square(user?.id ?? null),
    // Guests see how many, too.
    enabled: on,
    ...live(how),
    queryFn: ({ signal }) => get<SquareWatchView>("square/watch", signal),
  });
  useReadOnBack(on && how !== undefined, query.refetch);
  return query;
}

/**
 * This many 微通知 set aside for 红包广场 in all, or one more than there are
 * by now (new 红包 use them up meanwhile); 0 calls it off.
 */
export function useSetSquareWatch() {
  const { user } = useIdentity();
  const put = usePut();
  const queryClient = useQueryClient();
  const key = noticeKeys.square(user?.id ?? null);
  return useMutation({
    mutationFn: async (wanted: number | "more") => {
      const reserved =
        wanted === "more"
          ? ((await get<SquareWatchView>("square/watch")).squareWatch
              ?.reserved ?? 0) + 1
          : wanted;
      return {
        ...(await put<SquareWatchView>("square/watch", { reserved })),
        reserved,
      };
    },
    onSuccess: async ({ reserved, ...view }) => {
      await moved(queryClient, user?.id, key, view);
      // Too few to set aside: the way to add some.
      if (view.short) askForNotices({ activityId: null, reserved });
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
