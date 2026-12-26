import type {
  AdminAdjustmentsQuery,
  AdminBalanceDay,
  AdminBalanceOverview,
  AdminLedgerCheck,
  AdminMembersQuery,
  AdminTopupsQuery,
  AdminTransfersQuery,
  AdminUserListItem,
  AdminWithdrawalsQuery,
  BalanceAdjustmentInput,
  BalanceInviteLink,
  BalanceTopup,
  ClaimConvertStats,
  CreateInviteLinkInput,
  PlatformApp,
  ReleaseWithdrawalInput,
  SavePlatformAppInput,
  TopupTrouble,
  UpdateBalanceSettingsInput,
} from "@hb/contracts";
import {
  type InfiniteData,
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import type { api } from "../api";
import { readResponse } from "./activities";
import { adminKey, useAdminIdentity } from "./admin";
import { sessionQueryKey } from "./auth";
import { haptic } from "./haptics";

// 网站管理 · 🐟额 (docs/balance-design.md §7): its own reads, and the few
// writes an admin makes (查单, 确认到账, 处理好了, 结束转出, 调整, settings,
// the platform app).

type AdminBalance = (typeof api)["api"]["admin"]["balance"];
type Read<T extends { $get: unknown }> = InferResponseType<T["$get"], 200>;

/** The four lists and 要处理, by their path. */
type Lists = {
  topups: Read<AdminBalance["topups"]>;
  withdrawals: Read<AdminBalance["withdrawals"]>;
  transfers: Read<AdminBalance["transfers"]>;
  adjustments: Read<AdminBalance["adjustments"]>;
  attention: Read<AdminBalance["attention"]>;
};
type Queries = {
  topups: AdminTopupsQuery;
  withdrawals: AdminWithdrawalsQuery;
  transfers: AdminTransfersQuery;
  adjustments: AdminAdjustmentsQuery;
  attention: Record<string, never>;
};
export type AdminTopupItem = Lists["topups"]["items"][number];
export type AdminTopupDetail = Read<AdminBalance["topups"][":id"]>;
export type AdminWithdrawalItem = Lists["withdrawals"]["items"][number];
export type AdminWithdrawalDetail = Read<AdminBalance["withdrawals"][":id"]>;
export type AdminTransferItem = Lists["transfers"]["items"][number];
export type AdminAdjustmentItem = Lists["adjustments"]["items"][number];
export type AdminInviteList = Read<AdminBalance["invites"]>;
export type AdminInviteLinkList = Read<AdminBalance["invite-links"]>;
export type AdminMemberList = Read<AdminBalance["members"]>;
export type AdminUserBalance = Read<AdminBalance["users"][":id"]>;
export type AdminBalanceRecords = Read<AdminBalance["users"][":id"]["records"]>;
export type AdminBalanceRecord = AdminBalanceRecords["items"][number];
export type AdminRecordFilter =
  | "all"
  | "topup"
  | "withdrawal"
  | "hongbao"
  | "transfer"
  | "adjustment";
export type BalanceSettingsResponse = Read<AdminBalance["settings"]>;

/** "topups?q=…&cursor=…": what is not set is left out. */
function pathWith(
  path: string,
  query: Record<string, string | null | undefined>,
) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    if (value) params.set(name, value);
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

async function read<T>(path: string, signal: AbortSignal) {
  return readResponse<T>(
    await fetch(`/api/admin/balance/${path}`, { signal, cache: "no-store" }),
  );
}

async function write<T>(
  method: "POST" | "PATCH" | "PUT",
  path: string,
  csrfToken: string,
  body?: unknown,
) {
  // 震动反馈: a change asked for, felt as it answers.
  try {
    const saved = await readResponse<T>(
      await fetch(`/api/admin/balance/${path}`, {
        method,
        headers: {
          "X-CSRF-Token": csrfToken,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      }),
    );
    haptic("success");
    return saved;
  } catch (error) {
    haptic("error");
    throw error;
  }
}

const key = (identity: string, ...rest: unknown[]) =>
  adminKey(identity, "balance", ...rest);

/**
 * 发放失败转入🐟额 so far (docs/claim-convert-design.md §8.6), under its
 * switch: read with the page, once.
 */
export function useClaimConvertStats() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: key(identity, "claim-conversions"),
    queryFn: async ({ signal }) =>
      (
        await readResponse<{ stats: ClaimConvertStats }>(
          await fetch("/api/admin/claim-conversions", {
            signal,
            cache: "no-store",
          }),
        )
      ).stats,
    retry: false,
  });
}

type BalanceWaiting = Pick<
  AdminBalanceOverview,
  "attention" | "sending" | "paying"
>;

/**
 * What a new read of what waits means for the rest: 要处理's count moved,
 * so the lists it counts read again too (the one on screen now, the rest
 * when shown), and the count and the rows under it agree, with no second
 * poll (sweep 2026-11-21 ADM-2); and so does the session, whose number the
 * tab shows (lib/admin.ts useAdminWaiting). Whether what is held moved
 * with it.
 */
function takeWaiting(
  queryClient: QueryClient,
  identity: string,
  now: BalanceWaiting,
) {
  const before = queryClient.getQueryData<BalanceWaiting>(
    key(identity, "waiting"),
  );
  if (!before) return false;
  const counted =
    before.attention.topups !== now.attention.topups ||
    before.attention.withdrawals !== now.attention.withdrawals;
  if (counted) {
    void queryClient.invalidateQueries({ queryKey: sessionQueryKey });
    for (const part of ["attention", "topups", "withdrawals"])
      void queryClient.invalidateQueries(
        { queryKey: key(identity, part) },
        { cancelRefetch: false },
      );
  }
  return counted || before.sending.minor !== now.sending.minor;
}

/**
 * What everyone has. Read with the page, on 刷新, and after something here
 * or on the poll changed it: it adds up every account (balance/admin.ts).
 * What waits for the 站长 is read again every 30 s on its own, only from
 * rows still open.
 */
export function useBalanceOverview() {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  const overview = useQuery({
    queryKey: key(identity, "overview"),
    queryFn: async ({ signal }) => {
      const data = await read<AdminBalanceOverview>("overview", signal);
      const { attention, sending, paying } = data;
      takeWaiting(queryClient, identity, data);
      // The newest of what waits too: the poll goes on from here.
      queryClient.setQueryData<BalanceWaiting>(key(identity, "waiting"), {
        attention,
        sending,
        paying,
      });
      return data;
    },
    retry: false,
  });
  const waiting = useQuery({
    queryKey: key(identity, "waiting"),
    enabled: overview.data !== undefined,
    queryFn: async ({ signal }) => {
      const data = await read<BalanceWaiting>("waiting", signal);
      // The total and its parts are read as one, not half of each.
      if (takeWaiting(queryClient, identity, data))
        void queryClient.invalidateQueries({
          queryKey: key(identity, "overview"),
        });
      return data;
    },
    retry: false,
    staleTime: 25_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  // 等付款 comes and goes without moving the total, so it is said from the
  // poll, not from a new read of everyone.
  return {
    overview,
    attention: waiting.data?.attention,
    paying: waiting.data?.paying,
  };
}

/** 最近 30 天进出: with the page and on 刷新 (balance/admin-flow.ts). */
export function useBalanceFlow() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: key(identity, "flow"),
    queryFn: ({ signal }) => read<{ days: AdminBalanceDay[] }>("flow", signal),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

/**
 * 对账: it goes through every entry, so each time the page opens and on
 * 刷新, never by the 30 s poll (balance/admin-ledger.ts). Opened again it
 * is read again: 概览's line about it may be newer than the last one here.
 */
export function useLedgerCheck() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: key(identity, "ledger-check"),
    queryFn: ({ signal }) => read<AdminLedgerCheck>("ledger-check", signal),
    retry: false,
    refetchOnMount: "always",
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

/** One of the lists, 20 at a time, newest first, as `query` narrows it. */
export function useAdminBalanceList<K extends keyof Lists>(
  kind: K,
  query: Omit<Queries[K], "cursor" | "id">,
) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    queryKey: key(identity, kind, query),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      read<Lists[K]>(pathWith(kind, { ...query, cursor: pageParam }), signal),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/**
 * One row by its id, for a link to it from another page or one no longer
 * among the rows read; null when there is no such row in this list.
 */
export function useAdminBalanceRow<
  K extends "topups" | "withdrawals" | "transfers" | "adjustments",
>(kind: K, id: string | null, missing: boolean) {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: key(identity, kind, "row", id),
    enabled: id !== null && missing,
    queryFn: async ({ signal }) => {
      const found = await read<Lists[K]>(pathWith(kind, { id }), signal);
      return (found.items[0] ?? null) as Lists[K]["items"][number] | null;
    },
    retry: false,
  });
}

export function useAdminTopup(id: string | null) {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: key(identity, "topup", id),
    enabled: id !== null,
    queryFn: ({ signal }) =>
      read<AdminTopupDetail>(`topups/${id ?? ""}`, signal),
    retry: false,
  });
}

/** One 转出: read again every 10 s while 发放中. */
export function useAdminWithdrawal(id: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: key(identity, "withdrawal", id),
    queryFn: async ({ signal }) => {
      const before = queryClient.getQueryData<AdminWithdrawalDetail>(
        key(identity, "withdrawal", id),
      );
      const data = await read<AdminWithdrawalDetail>(
        `withdrawals/${id}`,
        signal,
      );
      // It moved on (已发放, 转出失败): the lists that show its row, and the
      // counts, read again, so the row beside this detail says the same
      // (sweep 2026-11-21 ADM-2).
      if (before && before.withdrawal.status !== data.withdrawal.status)
        for (const part of [
          "withdrawals",
          "attention",
          "transfers",
          "overview",
        ])
          void queryClient.invalidateQueries(
            { queryKey: key(identity, part) },
            { cancelRefetch: false },
          );
      return data;
    },
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.withdrawal.status === "sending" ? 10_000 : false,
  });
}

/**
 * 刷新 on the 🐟额 tab reads, besides the overview, whatever else of it is
 * on screen: the list shown (every batch loaded so far, 07 §1) and an open
 * detail. Hidden lists cost nothing (sweep 2026-11-21 ADM-2).
 */
export function useRereadShownBalance() {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  return () =>
    queryClient.refetchQueries({
      queryKey: key(identity),
      type: "active",
      // The overview brings what waits with it.
      predicate: ({ queryKey }) =>
        queryKey[3] !== "overview" && queryKey[3] !== "waiting",
    });
}

/** 开通的人: everyone who may 转入, read when the modal shows them. */
export function useAdminMembers(
  enabled: boolean,
  query: Omit<AdminMembersQuery, "cursor">,
) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    queryKey: key(identity, "members", query),
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      read<AdminMemberList>(
        pathWith("members", { ...query, cursor: pageParam }),
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** 邀请记录: every invitation, read when its modal opens. */
export function useAdminInvites(enabled: boolean) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    queryKey: key(identity, "invites"),
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      read<AdminInviteList>(
        `invites${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

/** 通用链接: every one made, read when that page of the modal shows. */
export function useAdminInviteLinks(enabled: boolean) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    queryKey: key(identity, "invite-links"),
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      read<AdminInviteLinkList>(
        `invite-links${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

export function useAdminUserBalance(userId: string, enabled = true) {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: key(identity, "user", userId),
    enabled,
    queryFn: ({ signal }) => read<AdminUserBalance>(`users/${userId}`, signal),
    retry: false,
  });
}

/** One person's 明细, by kind, 20 at a time: read when 全部明细 is open. */
export function useAdminUserRecords(
  userId: string,
  filter: AdminRecordFilter,
  enabled: boolean,
) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    // Under the person's: a 调整 reads it again with the rest.
    queryKey: key(identity, "user", userId, "records", filter),
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      read<AdminBalanceRecords>(
        pathWith(`users/${userId}/records`, { filter, cursor: pageParam }),
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useBalanceSettings() {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: key(identity, "settings"),
    queryFn: ({ signal }) => read<BalanceSettingsResponse>("settings", signal),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

/** The writes: each reads again what it changed (and 操作记录). */
export function useBalanceAdmin(csrfToken: string) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  const refresh = (...rest: unknown[]) =>
    queryClient.invalidateQueries({ queryKey: key(identity, ...rest) });
  // 操作记录, for the writes it lists.
  const refreshAudit = () =>
    queryClient.invalidateQueries({ queryKey: adminKey(identity, "audit") });
  // A 转入 looked at: it, the lists it is in, what is held, and with that
  // the tab's number (takeWaiting).
  const afterTopup = async (id: string) => {
    await Promise.all([
      refresh("topup", id),
      refresh("topups"),
      refresh("attention"),
      refresh("overview"),
    ]);
  };
  return {
    check: async (id: string) => {
      const result = await write<{ topup: BalanceTopup }>(
        "POST",
        `topups/${id}/check`,
        csrfToken,
      );
      await afterTopup(id);
      return result;
    },
    confirm: async (id: string, reason: string) => {
      const result = await write<{ topup: BalanceTopup }>(
        "POST",
        `topups/${id}/confirm`,
        csrfToken,
        { reason },
      );
      await Promise.all([afterTopup(id), refreshAudit()]);
      return result;
    },
    /** 处理好了: only the trouble that was on screen (409 if another came). */
    settle: async (id: string, trouble: TopupTrouble) => {
      try {
        await write<{ topup: BalanceTopup }>(
          "POST",
          `topups/${id}/settle`,
          csrfToken,
          { trouble },
        );
      } catch (error) {
        // What it is held by now, beside what went wrong.
        void afterTopup(id);
        throw error;
      }
      await afterTopup(id);
    },
    /** 结束这笔转出: `userId`, whose 🐟 it gives back. */
    releaseWithdrawal: async (
      id: string,
      userId: string,
      input: ReleaseWithdrawalInput,
    ) => {
      // Its detail opens over its payment's too (付款). Also after a failure:
      // the lookup may have found the order, or the answer was lost.
      const reread = () =>
        Promise.all([
          refresh("withdrawal", id),
          refresh("withdrawals"),
          refresh("attention"),
          refresh("transfers"),
          refresh("overview"),
          refresh("user", userId),
          queryClient.invalidateQueries({
            queryKey: adminKey(identity, "payments"),
          }),
          queryClient.invalidateQueries({ queryKey: sessionQueryKey }),
          refreshAudit(),
        ]);
      try {
        await write<AdminWithdrawalDetail>(
          "POST",
          `withdrawals/${id}/release`,
          csrfToken,
          input,
        );
      } catch (error) {
        void reread();
        throw error;
      }
      await reread();
    },
    adjust: async (userId: string, input: BalanceAdjustmentInput) => {
      const reread = () =>
        Promise.all([
          refresh("user", userId),
          // An open 转入 says whether it was taken back: read again also
          // when no answer came, or it would offer its 扣回 a second time.
          refresh("topup"),
          refresh("adjustments"),
          refresh("members"),
          refresh("overview"),
          refreshAudit(),
        ]);
      let result: {
        adjustment: unknown;
        account: AdminUserBalance["account"];
      };
      try {
        result = await write<typeof result>(
          "POST",
          `users/${userId}/adjustments`,
          csrfToken,
          input,
        );
      } catch (error) {
        // Also after a failure: one with no answer may have been written
        // all the same, and 可用 and 明细 then show it (sweep 2026-11-21
        // ADM-4). Not waited for: the error shows at once.
        void reread();
        throw error;
      }
      // 用户's rows beside this detail say the same 🐟 at once, wherever the
      // list has been read to.
      const { availableMinor, lockedMinor } = result.account;
      queryClient.setQueriesData<
        InfiniteData<{ items: AdminUserListItem[]; nextCursor: string | null }>
      >(
        {
          queryKey: adminKey(identity, "users"),
          predicate: ({ queryKey }) => queryKey[3] !== "detail",
        },
        (list) =>
          list?.pages && {
            ...list,
            pages: list.pages.map((page) => ({
              ...page,
              items: page.items.map((user) =>
                user.id === userId
                  ? { ...user, fish: { availableMinor, lockedMinor } }
                  : user,
              ),
            })),
          },
      );
      await reread();
      return result;
    },
    createInviteLink: async (input: CreateInviteLinkInput) => {
      const result = await write<{ link: BalanceInviteLink; url: string }>(
        "POST",
        "invite-links",
        csrfToken,
        input,
      );
      await refresh("invite-links");
      return result;
    },
    stopInviteLink: async (id: string) => {
      const result = await write<{ link: BalanceInviteLink }>(
        "POST",
        `invite-links/${id}/stop`,
        csrfToken,
      );
      await refresh("invite-links");
      return result;
    },
    saveSettings: async (input: UpdateBalanceSettingsInput) => {
      const result = await write<{ settings: unknown }>(
        "PATCH",
        "settings",
        csrfToken,
        input,
      );
      await refresh("settings");
      return result;
    },
    savePlatformApp: async (input: SavePlatformAppInput) => {
      const result = await write<{ platformApp: PlatformApp }>(
        "PUT",
        "platform-app",
        csrfToken,
        input,
      );
      await Promise.all([refresh("settings"), refresh("overview")]);
      return result;
    },
    /** Someone's 开放接口密钥, stopped with a reason they will read. */
    revokeApiKey: async (userId: string, keyId: string, reason: string) => {
      const result = await write<{ key: unknown }>(
        "POST",
        `api-keys/${keyId}/revoke`,
        csrfToken,
        { reason },
      );
      await refresh("user", userId);
      return result;
    },
    /** 取消 PLUS, with a reason they will read. Their 🐟 stay. */
    cancelPlus: async (userId: string, reason: string) => {
      // Their PLUS tag in 用户, 开通的人, and their links in 邀请记录. Also
      // after a failure: one with no answer may have been done all the same.
      const reread = () =>
        Promise.all([
          refresh("user", userId),
          refresh("members"),
          refresh("overview"),
          refresh("invites"),
          ...["users", "audit"].map((part) =>
            queryClient.invalidateQueries({
              queryKey: adminKey(identity, part),
            }),
          ),
        ]);
      try {
        await write("POST", `users/${userId}/cancel-plus`, csrfToken, {
          reason,
        });
      } catch (error) {
        void reread();
        throw error;
      }
      await reread();
    },
    checkPlatformApp: async () => {
      const result = await write<{ platformApp: PlatformApp }>(
        "POST",
        "platform-app/check",
        csrfToken,
      );
      await Promise.all([refresh("settings"), refresh("overview")]);
      return result;
    },
  };
}
