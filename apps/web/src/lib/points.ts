// 三方积分 on 红包站 (docs/third-party-points-design.md): the systems a
// sender may pick, one system as anyone sees it, the owner's 配置页 and
// 自检, a sender's key, and the 站长's panel. These routes are outside the
// typed client (api/src/app.ts, TS2589): plain fetch, read the same way.
import type {
  PointsSystemConfig,
  PointsSystemStatus,
  PublicPointsSystem,
} from "@hb/contracts";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { readResponse } from "./activities";
import { adminKey, useAdminIdentity } from "./admin";
import { sessionQueryKey } from "./auth";
import { useIdentity } from "./session";

export type PointsCopy = {
  intro: string;
  keyGuide: string;
  noRecipient: string;
  arrival: string;
  notAllowed: string;
  insufficient: string;
  keyInvalid: string;
};

export type PointsSystemView = PublicPointsSystem & PointsCopy;

export type PointsDetail = {
  system: PointsSystemView & {
    ownerUsername: string;
    onlineAt: number | null;
    mine: boolean;
    /** Paused: by whom, and why when they wrote it (§17). */
    pausedBy?: "admin" | "owner";
    pauseReason?: string | null;
  };
  key: PointsKeyView | null;
};

export type PointsKeyView = {
  accountId: string | null;
  accountUsername: string | null;
  status: "ok" | "invalid";
  checkedAt: number;
  updatedAt: number;
};

export type PointsOwnerView = PointsSystemView & {
  baseUrl: string;
  rate: number;
  endpointVersion: number;
  hasTestKey: boolean;
  testRecipientId: string | null;
  passed: boolean;
  passedTestId: string | null;
  lastTestStartedAt: number | null;
  submittedAt: number | null;
  reviewedAt: number | null;
  reviewNote: string | null;
  onlineAt: number | null;
  pausedBy: string | null;
  pausedAt: number | null;
  /** Why it was paused, as its pauser wrote it (§17). */
  pauseReason: string | null;
  retiredAt: number | null;
  breakerUntil: number | null;
  version: number;
  createdAt: number;
  updatedAt: number;
};

export type SelfTestStep = {
  n: number;
  title: string;
  ok: boolean;
  sent: string;
  got: string;
  ms: number;
  note?: string;
};

export type SelfTestRun = {
  id: string;
  endpointVersion: number;
  baseUrl: string;
  step: number;
  status: "running" | "passed" | "failed";
  steps: SelfTestStep[];
  startedAt: number;
  finishedAt: number | null;
};

export type PointsBalance =
  | {
      kind: "ok";
      available: number;
      /** What one's other 红包 of the system, open or ended, may still pay:
       * opening needs 可用 to cover it and the new one's pool. */
      committed: number;
      /** The part of it that may be out of 可用 already, or come to less. */
      unsure: number;
      accountId: string;
      accountUsername: string;
      key: PointsKeyView | null;
    }
  | {
      kind: "no_key" | "key_invalid" | "unreachable";
      key: PointsKeyView | null;
    };

export const statusWords: Record<PointsSystemStatus, string> = {
  draft: "草稿",
  reviewing: "待审核",
  online: "已上线",
  paused: "已暂停",
  retired: "已下架",
};

/** 我的 → 三方积分密钥: a key one pasted, and the system it is for (§8). */
export type MyPointsKey = { system: PublicPointsSystem; key: PointsKeyView };

export const pointsKeys = {
  online: ["points", "online"] as const,
  myKeys: (userId: string) => ["points", userId, "keys"] as const,
  detail: (id: string, userId: string | null) =>
    ["points", "detail", id, userId ?? "guest"] as const,
  mine: (userId: string) => ["points", userId, "mine"] as const,
  own: (userId: string, id: string) => ["points", userId, "own", id] as const,
  trend: (userId: string, id: string) =>
    ["points", userId, "trend", id] as const,
  balance: (userId: string, id: string) =>
    ["points", userId, "balance", id] as const,
  admin: ["points", "admin"] as const,
  adminOne: (id: string) => ["points", "admin", id] as const,
  records: (scope: RecordsScope, id: string) =>
    ["points", "records", scope, id] as const,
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

function useSend() {
  const { csrfToken } = useIdentity();
  return async <T>(
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ) =>
    readResponse<T>(
      await fetch(`/api/${path}`, {
        method,
        credentials: "same-origin",
        headers: {
          "X-CSRF-Token": csrfToken ?? "",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
}

/** The form's choices: the switch, and the systems online (§8). */
export function useOnlinePoints(enabled = true) {
  return useQuery({
    queryKey: pointsKeys.online,
    queryFn: ({ signal }) =>
      get<{ enabled: boolean; items: PointsSystemView[] }>("points", signal),
    enabled,
    staleTime: 60_000,
  });
}

/** One system as anyone sees it, with the viewer's own key (§9). */
export function usePointsDetail(id: string) {
  const { user } = useIdentity();
  return useQuery({
    queryKey: pointsKeys.detail(id, user?.id ?? null),
    queryFn: ({ signal }) =>
      get<PointsDetail>(`points/${encodeURIComponent(id)}`, signal),
    enabled: id !== "",
    staleTime: 60_000,
  });
}

/** The keys one has pasted, wherever (§8); read again with any change. */
export function useMyPointsKeys(userId: string) {
  return useQuery({
    queryKey: pointsKeys.myKeys(userId),
    queryFn: ({ signal }) =>
      get<{ items: MyPointsKey[] }>("me/points-keys", signal),
    enabled: userId !== "",
    retry: false,
  });
}

export function useMyPoints(userId: string) {
  return useQuery({
    queryKey: pointsKeys.mine(userId),
    queryFn: ({ signal }) =>
      get<{
        items: PointsOwnerView[];
        plus: boolean;
        canAdd: boolean;
        max: number;
      }>("me/points", signal),
    enabled: userId !== "",
  });
}

export function useOwnPoints(userId: string, id: string) {
  return useQuery({
    queryKey: pointsKeys.own(userId, id),
    queryFn: ({ signal }) =>
      get<{ system: PointsOwnerView; tests: SelfTestRun[] }>(
        `me/points/${encodeURIComponent(id)}`,
        signal,
      ),
    enabled: userId !== "" && id !== "",
  });
}

/** 额度 now with one's saved key (§8): asked when shown, never by itself. */
export function usePointsBalance(userId: string, id: string, enabled = true) {
  return useQuery({
    queryKey: pointsKeys.balance(userId, id),
    queryFn: ({ signal }) =>
      get<PointsBalance>(`me/points/${encodeURIComponent(id)}/balance`, signal),
    enabled: enabled && userId !== "" && id !== "",
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** The owner's writes; each answers with the system, and lists read again. */
export function usePointsOwnerActions(userId: string) {
  const send = useSend();
  const queryClient = useQueryClient();
  const settle = (system?: PointsOwnerView) => {
    void queryClient.invalidateQueries({ queryKey: pointsKeys.mine(userId) });
    if (system)
      void queryClient.invalidateQueries({
        queryKey: pointsKeys.own(userId, system.id),
      });
    void queryClient.invalidateQueries({ queryKey: pointsKeys.online });
  };
  return {
    create: useMutation({
      mutationFn: (config: PointsSystemConfig) =>
        send<{ system: PointsOwnerView }>("POST", "me/points", config),
      onSuccess: ({ system }) => settle(system),
    }),
    update: useMutation({
      mutationFn: (input: {
        id: string;
        version: number;
        config: PointsSystemConfig;
      }) =>
        send<{ system: PointsOwnerView }>(
          "PATCH",
          `me/points/${encodeURIComponent(input.id)}`,
          { version: input.version, config: input.config },
        ),
      onSuccess: ({ system }) => settle(system),
    }),
    selfTest: useMutation({
      mutationFn: (input: {
        id: string;
        testKey?: string;
        testRecipientId: number;
      }) =>
        send<{
          test: { id: string; passed: boolean; steps: SelfTestStep[] };
          system: PointsOwnerView;
        }>("POST", `me/points/${encodeURIComponent(input.id)}/self-test`, {
          ...(input.testKey ? { testKey: input.testKey } : {}),
          testRecipientId: input.testRecipientId,
        }),
      onSuccess: ({ system }) => settle(system),
    }),
    act: useMutation({
      mutationFn: (input: {
        id: string;
        action: "submit" | "pause" | "resume" | "retire";
        /** 暂停's reason (§17), optional. */
        reason?: string;
      }) =>
        send<{ system: PointsOwnerView }>(
          "POST",
          `me/points/${encodeURIComponent(input.id)}/${input.action}`,
          input.action === "pause" ? { reason: input.reason ?? "" } : undefined,
        ),
      onSuccess: ({ system }) => settle(system),
    }),
  };
}

/** A sender's key (§8): paste or replace, and remove. */
export function usePointsKeyActions(userId: string, systemId: string) {
  const send = useSend();
  const queryClient = useQueryClient();
  const settle = () => {
    void queryClient.invalidateQueries({
      queryKey: ["points", "detail", systemId],
    });
    void queryClient.invalidateQueries({ queryKey: pointsKeys.myKeys(userId) });
    void queryClient.invalidateQueries({
      queryKey: pointsKeys.balance(userId, systemId),
    });
  };
  return {
    save: useMutation({
      mutationFn: (key: string) =>
        send<{ key: PointsKeyView; available: number }>(
          "PUT",
          `me/points/${encodeURIComponent(systemId)}/key`,
          { key },
        ),
      onSuccess: () => {
        // 没填密钥 was read before this one was pasted: not what to show
        // while its own balance is read.
        const queryKey = pointsKeys.balance(userId, systemId);
        if (
          queryClient.getQueryData<PointsBalance>(queryKey)?.kind === "no_key"
        )
          queryClient.getQueryCache().find({ queryKey })?.reset();
        settle();
      },
    }),
    remove: useMutation({
      mutationFn: () =>
        send<{ removed: boolean }>(
          "DELETE",
          `me/points/${encodeURIComponent(systemId)}/key`,
        ),
      onSuccess: settle,
    }),
  };
}

export type AdminPointsRow = PointsOwnerView & {
  /** The adder, by this site's id: 用户's detail opens with it. */
  ownerId: string;
  ownerUsername: string;
  missedInRow: number;
  today: {
    calls: Partial<Record<"balance" | "transfer" | "query", number>>;
    total: number;
    answeredRate: number | null;
    averageMs: number | null;
  };
  openHongbao: number;
  unseenChanges: number;
  /** Payouts with no known result: the ones the 站长 has to settle. */
  attention: number;
  /** 发放质量 (§17): the last 7 days and the last 24 hours. */
  week: PayoutQuality;
  day: PayoutQuality;
  /** Enough payouts in a day, most refused for the recipient. */
  failing: boolean;
};

export type PayoutQuality = {
  confirmed: number;
  noRecipient: number;
  notAllowed: number;
  otherFailed: number;
  waiting: number;
};

/** The share of ended payouts that failed, or null with none ended. */
export function failedShare(quality: PayoutQuality) {
  const failed = quality.noRecipient + quality.notAllowed + quality.otherFailed;
  const ended = quality.confirmed + failed;
  return ended ? failed / ended : null;
}

/** 操作记录 (§17): one thing that happened, and who did it. */
export type PointsEvent = {
  id: string;
  at: number;
  actor: "admin" | "owner" | "system";
  actorUsername: string | null;
  action: string;
  note: string | null;
};

/** 用量 (§17 第二批): keys, 红包, senders, claimants, and what went out. */
export type PointsUsage = {
  keys: number;
  invalidKeys: number;
  hongbao: number;
  senders: number;
  claimants: number;
  week: { count: number; amountMinor: number };
  all: { count: number; amountMinor: number };
};

/** One day of 近 14 天走势 (midnight in Shanghai, ms). */
export type PointsTrendDay = {
  day: number;
  confirmed: number;
  failed: number;
  averageMs: number | null;
};

/** The detail's 用量 and 走势, read when a system is opened (the 站长's). */
export function useAdminPointsUsage(id: string) {
  return useQuery({
    queryKey: [...pointsKeys.adminOne(id), "usage"],
    queryFn: ({ signal }) =>
      get<{ usage: PointsUsage; trend: PointsTrendDay[] }>(
        `admin/points/${encodeURIComponent(id)}/usage`,
        signal,
      ),
    enabled: id !== "",
  });
}

/**
 * The issuer's own 近 14 天走势. It counts 14 days of payouts and calls, so
 * it is read as the page opens and by nothing else: not on coming back to
 * the window, nor with 刷新.
 */
export function useOwnPointsTrend(userId: string, id: string) {
  return useQuery({
    queryKey: pointsKeys.trend(userId, id),
    queryFn: ({ signal }) =>
      get<{ trend: PointsTrendDay[] }>(
        `me/points/${encodeURIComponent(id)}/trend`,
        signal,
      ),
    enabled: userId !== "" && id !== "",
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

/** 红包作者 (§17 第二批): one row a sender, the most in 7 days first. */
export type PointsSender = {
  /** Only in the 站长's list. */
  userId?: string;
  username: string;
  hongbao: number;
  open: number;
  lastOpenedAt: number;
  all: { count: number; amountMinor: number };
  weekAmountMinor: number;
  key: "ok" | "invalid" | "none";
};

/** A system's 操作记录, newest first, 50 at a time (the 站长's). */
export function useAdminPointsEvents(id: string) {
  return useInfiniteQuery({
    queryKey: [...pointsKeys.adminOne(id), "events"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      get<{ items: PointsEvent[]; nextCursor: string | null }>(
        `admin/points/${encodeURIComponent(id)}/events${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    enabled: id !== "",
  });
}

export type AdminPointsDetail = {
  system: PointsOwnerView & { ownerId: string; ownerUsername: string };
  tests: SelfTestRun[];
  changes: {
    id: string;
    field: string;
    before: string;
    after: string;
    createdAt: number;
    seenAt: number | null;
    username: string;
  }[];
};

export function useAdminPoints() {
  return useQuery({
    queryKey: pointsKeys.admin,
    queryFn: ({ signal }) =>
      get<{
        settings: { enabled: boolean; version: number; updatedAt: number };
        systems: AdminPointsRow[];
      }>("admin/points", signal),
  });
}

export function useAdminPointsDetail(id: string) {
  return useQuery({
    queryKey: pointsKeys.adminOne(id),
    queryFn: ({ signal }) =>
      get<AdminPointsDetail>(`admin/points/${encodeURIComponent(id)}`, signal),
    enabled: id !== "",
  });
}

export function useAdminPointsActions() {
  const send = useSend();
  const identity = useAdminIdentity();
  const queryClient = useQueryClient();
  // The session holds the 站长's red dot (pointsAttention): its own key,
  // not ["session"], which matched nothing (sweep 2026-11-21, F7). 操作记录
  // lists each of these.
  const settle = () => {
    void queryClient.invalidateQueries({ queryKey: ["points"] });
    void queryClient.invalidateQueries({ queryKey: sessionQueryKey });
    void queryClient.invalidateQueries({
      queryKey: adminKey(identity, "audit"),
    });
  };
  return {
    // PATCH answers the saved settings with their new version (ADM-3).
    settings: useMutation({
      mutationFn: (input: { enabled: boolean; version: number }) =>
        send<{
          settings: { enabled: boolean; version: number; updatedAt: number };
        }>("PATCH", "admin/points/settings", input),
      onSuccess: settle,
    }),
    review: useMutation({
      mutationFn: (input: { id: string; approve: boolean; note: string }) =>
        send("POST", `admin/points/${encodeURIComponent(input.id)}/review`, {
          approve: input.approve,
          note: input.note,
        }),
      onSuccess: settle,
    }),
    act: useMutation({
      mutationFn: (input: {
        id: string;
        action: "pause" | "resume" | "retire";
        /** 暂停's reason (§17), optional. */
        reason?: string;
      }) =>
        send(
          "POST",
          `admin/points/${encodeURIComponent(input.id)}/${input.action}`,
          input.action === "pause" ? { reason: input.reason ?? "" } : undefined,
        ),
      onSuccess: settle,
    }),
    seen: useMutation({
      mutationFn: (id: string) =>
        send("POST", `admin/points/${encodeURIComponent(id)}/changes/seen`),
      onSuccess: settle,
    }),
    // 站长调每秒最多调用 (§17 第三批).
    rate: useMutation({
      mutationFn: (input: { id: string; rate: number }) =>
        send("POST", `admin/points/${encodeURIComponent(input.id)}/rate`, {
          rate: input.rate,
        }),
      onSuccess: settle,
    }),
    payout: useMutation({
      mutationFn: (input: { id: string; action: "requery" | "fail" }) =>
        send(
          "POST",
          `admin/points/payouts/${encodeURIComponent(input.id)}/${input.action}`,
        ),
      onSuccess: settle,
    }),
  };
}

/** Why a payout stopped, for the 站长 and the issuer (§7). */
export const payoutReasonWords: Record<string, string> = {
  insufficient: "余额不够",
  key_invalid: "密钥已失效",
  key_removed: "密钥删了",
  no_recipient: "找不到收款人",
  not_allowed: "不让发",
  bad_request: "参数不对",
  conflict: "单号冲突",
  network: "连不上",
  stopped: "红包已停",
  retired: "已下架",
  admin: "站长标为发放失败",
  mismatch: "回复对不上",
  final_query: "等最后一次查单",
  // Its runs kept dying with no answer kept: 结果不明 for the 站长 (points/
  // payments.ts, sweep 2026-11-21 B10).
  interrupted: "发放中断",
};

/** Whose view of the records: the 站长's panel or the issuer's own page. */
export type RecordsScope = "admin" | "own";
export type PayoutFilter = "all" | "confirmed" | "waiting" | "failed";

/** One payout in 发放记录 (§7). */
export type PayoutRecord = {
  id: string;
  activityId: string;
  title: string;
  authorUsername: string;
  recipientUsername: string;
  /** The recipient's LINUX DO ID, as the issuer got it. */
  recipientId: string;
  amountMinor: number;
  outTradeNo: string;
  tradeNo: string | null;
  status: "pending" | "sending" | "held" | "unknown" | "confirmed" | "failed";
  reason: string | null;
  attempts: number;
  misses: number;
  resent: boolean;
  createdAt: number;
  updatedAt: number;
  doneAt: number | null;
  /** Only in the 站长's records: the people by this site's id, and whether
   * the 红包 has been deleted since (网站管理 has no page for it then). */
  recipientUserId?: string;
  authorId?: string;
  activityDeleted?: boolean;
};

/** Whose side stopped a payout: 要留意的's filter (§7). */
export type PayoutCause = "no_recipient" | "not_allowed" | "issuer" | "other";

/** The issuer answered against the protocol, or did not answer. */
const issuerReasons = new Set([
  "bad_request",
  "conflict",
  "network",
  "mismatch",
]);

/** 发放中断 is this site's own (its runs died), so it is 其他. */
export function payoutCauseOf({
  reason,
}: Pick<PayoutRecord, "reason">): PayoutCause {
  if (reason === "no_recipient" || reason === "not_allowed") return reason;
  return issuerReasons.has(reason ?? "") ? "issuer" : "other";
}

/** The most each list holds (points/records.ts). */
export const RECORDS_MAX = { attention: 100, search: 50, senders: 100 };

type Sum = { count: number; amountMinor: number };
type Totals = Record<"confirmed" | "waiting", Sum> & {
  /** 发放失败, and why (§17): the recipient's side, or anything else. */
  failed: Sum & { noRecipient?: number; notAllowed?: number; other?: number };
};
export type PayoutTotals = { today: Totals; week: Totals };

/** One 红包 of a system, with its payouts summed (§7 按红包). */
export type HongbaoRecord = {
  id: string;
  title: string;
  authorUsername: string;
  /** Only in the 站长's records. */
  authorId?: string;
  openedAt: number;
  endedAt: number | null;
  deleted: boolean;
  claimedCount: number;
} & Totals;

/** One call to the issuer in 调用记录 (§7). */
export type CallRecord = {
  id: string;
  kind: "balance" | "transfer" | "query";
  /** The issuer's result, or "missed:<why>" when there was no answer. */
  result: string;
  httpStatus: number | null;
  ms: number;
  at: number;
  outTradeNo: string | null;
};

export const callKinds: Record<CallRecord["kind"], string> = {
  balance: "查余额",
  transfer: "发放",
  query: "查单",
};

/** What the issuer answered, or why there was no answer to read. */
export const callResults: Record<string, string> = {
  ok: "成功",
  insufficient: "余额不够",
  no_recipient: "找不到收款人",
  not_allowed: "不让发",
  key_invalid: "密钥已失效",
  bad_request: "参数不对",
  conflict: "单号冲突",
  not_found: "没有这一笔",
  "missed:timeout": "10 秒没回复",
  "missed:network": "连不上",
  "missed:redirect": "接口跳转到了别的地址",
  "missed:too_large": "回复超过 64 KB",
  "missed:invalid": "回复的格式不对",
};

const recordsPath = (scope: RecordsScope, id: string, query: string) =>
  `${scope === "admin" ? "admin" : "me"}/points/${encodeURIComponent(id)}/records?${query}`;
const after = (cursor: string | null) =>
  cursor ? `&before=${encodeURIComponent(cursor)}` : "";

/** The top of 发放记录: today's and 7 days' sums, and 要处理的. */
export function useRecordsOverview(scope: RecordsScope, id: string) {
  return useQuery({
    queryKey: [...pointsKeys.records(scope, id), "overview"],
    queryFn: ({ signal }) =>
      get<{ totals: PayoutTotals; attention: PayoutRecord[] }>(
        recordsPath(scope, id, "kind=overview"),
        signal,
      ),
    enabled: id !== "",
  });
}

/** 红包作者 (§17 第二批): who sends with it, at most 100. */
export function useSenderRecords(scope: RecordsScope, id: string) {
  return useQuery({
    queryKey: [...pointsKeys.records(scope, id), "senders"],
    queryFn: ({ signal }) =>
      get<{ items: PointsSender[] }>(
        recordsPath(scope, id, "kind=senders"),
        signal,
      ),
    enabled: id !== "",
  });
}

/**
 * The system's 红包 (`open`: only those still running), the latest opened
 * first, 20 at a time.
 */
export function useHongbaoRecords(
  scope: RecordsScope,
  id: string,
  open = false,
) {
  return useInfiniteQuery({
    queryKey: [...pointsKeys.records(scope, id), "hongbao", open],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      get<{ items: HongbaoRecord[]; next: string | null }>(
        recordsPath(
          scope,
          id,
          `kind=hongbao${open ? "&open=1" : ""}${after(pageParam)}`,
        ),
        signal,
      ),
    getNextPageParam: (last) => last.next,
    enabled: id !== "",
  });
}

/** One 红包's payouts, 20 at a time; another filter keeps the old rows. */
export function useHongbaoPayouts(
  scope: RecordsScope,
  id: string,
  hongbaoId: string,
  filter: PayoutFilter,
) {
  return useInfiniteQuery({
    queryKey: [...pointsKeys.records(scope, id), "payouts", hongbaoId, filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      get<{
        items: PayoutRecord[];
        next: string | null;
        /** On the first page: the 红包 itself, with its sums. */
        hongbao: HongbaoRecord | null;
      }>(
        recordsPath(
          scope,
          id,
          `kind=payouts&hongbao=${encodeURIComponent(hongbaoId)}&filter=${filter}${after(pageParam)}`,
        ),
        signal,
      ),
    getNextPageParam: (last) => last.next,
    enabled: id !== "" && hongbaoId !== "",
    placeholderData: keepPreviousData,
  });
}

/** 搜一笔: by order number, LINUX DO ID or name. */
export function useSearchPayouts(scope: RecordsScope, id: string, q: string) {
  return useQuery({
    queryKey: [...pointsKeys.records(scope, id), "search", q],
    queryFn: ({ signal }) =>
      get<{ items: PayoutRecord[] }>(
        recordsPath(scope, id, `kind=search&q=${encodeURIComponent(q)}`),
        signal,
      ),
    enabled: id !== "" && q !== "",
    placeholderData: keepPreviousData,
  });
}

/** 调用记录, 20 at a time: only the failures (7 days), or every one. */
export function useCallRecords(
  scope: RecordsScope,
  id: string,
  problems: boolean,
) {
  return useInfiniteQuery({
    queryKey: [...pointsKeys.records(scope, id), "calls", problems],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      get<{ items: CallRecord[]; next: string | null }>(
        recordsPath(
          scope,
          id,
          `kind=calls${problems ? "&problems=1" : ""}${after(pageParam)}`,
        ),
        signal,
      ),
    getNextPageParam: (last) => last.next,
    enabled: id !== "",
    placeholderData: keepPreviousData,
  });
}
