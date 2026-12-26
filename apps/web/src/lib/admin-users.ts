import type {
  AdminCursorList,
  AdminUserJoined,
  AdminUserSending,
  AdminUserToken,
} from "@hb/contracts";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { readResponse } from "./activities";
import { adminKey, readAdmin, useAdminIdentity } from "./admin";
import { useIdentity } from "./session";

// 网站管理 · 用户: what one person's detail reads for each of its tabs
// (redesign/07 §10), only as that tab opens. All of it sits under the
// detail's own key, so one refresh reads what is on screen again.

const partKey = (identity: string, userId: string, part: string) =>
  adminKey(identity, "users", "detail", userId, part);

const partPath = (userId: string, part: string) =>
  `users/${encodeURIComponent(userId)}/${part}`;

/** 领到: 20 at a time, newest first. */
export function useAdminUserJoined(userId: string) {
  const identity = useAdminIdentity();
  return useInfiniteQuery({
    queryKey: partKey(identity, userId, "joined"),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readAdmin<AdminCursorList<AdminUserJoined>>(
        partPath(userId, "joined"),
        { cursor: pageParam ?? undefined },
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

/** 发出: the week's 份, 额度包 and merchants. */
export function useAdminUserSending(userId: string) {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: partKey(identity, userId, "sending"),
    queryFn: ({ signal }) =>
      readAdmin<AdminUserSending>(partPath(userId, "sending"), {}, signal),
    retry: false,
  });
}

/** 令牌: their 个人令牌, in use first. */
export function useAdminUserTokens(userId: string) {
  const identity = useAdminIdentity();
  return useQuery({
    queryKey: partKey(identity, userId, "tokens"),
    queryFn: ({ signal }) =>
      readAdmin<{ tokens: AdminUserToken[] }>(
        partPath(userId, "tokens"),
        {},
        signal,
      ),
    retry: false,
  });
}

/**
 * 停用 someone's 个人令牌, with the reason they read. The list is read again
 * either way, 操作记录 with it: a refusal is most often that it was stopped
 * meanwhile.
 */
export function useStopUserToken(userId: string) {
  const identity = useAdminIdentity();
  const { csrfToken } = useIdentity();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) =>
      readResponse<{ personalToken: AdminUserToken }>(
        await fetch(
          `/api/admin/personal-tokens/${encodeURIComponent(id)}/revoke`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-CSRF-Token": csrfToken ?? "",
            },
            body: JSON.stringify({ reason }),
            cache: "no-store",
          },
        ),
      ),
    onSettled: () =>
      Promise.all(
        [partKey(identity, userId, "tokens"), adminKey(identity, "audit")].map(
          (queryKey) => queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

/**
 * 刷新 on 用户 with someone open: their detail and the tab on screen, 发出's
 * latest 红包 with it (the 红包 list of theirs, kept under its own key).
 */
export function useRefreshAdminUser(userId: string | null) {
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  if (userId === null) return null;
  const again = (...rest: unknown[]) =>
    queryClient.refetchQueries({
      queryKey: adminKey(identity, ...rest),
      type: "active",
    });
  return {
    refetch: () =>
      Promise.all([
        again("users", "detail", userId),
        again("balance", "user", userId),
        again("activities", { authorId: userId }),
      ]),
  };
}
