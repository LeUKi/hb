import type {
  CodeFailureList,
  DiscoveryList,
  JudgeAnnouncementList,
  JudgeBackend,
  JudgeChallengerList,
  JudgeCheck,
  JudgeCheckInput,
  JudgeDeclarations,
  JudgeListingInput,
  JudgeNoticeInput,
  JudgePage,
  JudgeParamsCheck,
  JudgeParamsCheckInput,
  JudgeParamsFill,
  JudgeRecordFacts,
  JudgeRecordFilter,
  JudgeRecordList,
  JudgeRecordOther,
  JudgeRecordPeople,
  JudgeRecordPeopleSort,
  JudgeTry,
  JudgeTryInput,
  JudgeVersions,
  MyJudge,
  MyJudgeDetail,
  MyJudgmentList,
  SquareJudgeList,
  UpdateJudgeInput,
} from "@hb/contracts";
import { type AmountUnit, LDC_UNIT } from "@hb/contracts";
import {
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api";
import { readResponse } from "./activities";
import { useAccountSession } from "./auth";
import { balanceKeys } from "./balance";
import { useMerchantIdentity } from "./merchants";
import { useIdentity } from "./session";
import { amountText, shownAmount } from "./units";

// 代码判定红包 (docs/programmable-hongbao-design.md) on the web: 部署 and
// which code and tests a run was for, a claimant's 我的提交, its sender's
// 出错记录 and records.

/** The kit in the public repo (协议第 5 节). */
export const KIT_URL = "https://github.com/LeUKi/hb/tree/main/kit";
/** The kit's AGENTS.md as plain text: what an AI agent can read by URL. */
export const KIT_AGENTS_URL =
  "https://raw.githubusercontent.com/LeUKi/hb/main/kit/AGENTS.md";
/** The same on GitHub's page, for people: its sections have addresses. */
export const KIT_AGENTS_PAGE_URL =
  "https://github.com/LeUKi/hb/blob/main/kit/AGENTS.md";
/** The SDK's types as plain text. */
export const KIT_SDK_TYPES_URL =
  "https://raw.githubusercontent.com/LeUKi/hb/main/kit/page/hb.d.ts";

/** SHA-256 of the text as hex: judge.js's fingerprint, tests.json's digest. */
export async function textDigest(text: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Digests worked out lately, by text: the same text (a version pasted back,
 * the step opened again) has its digest at once. The latest few only.
 */
const digested = new Map<string, string>();

/** A text's digest, kept up as it changes; null while being worked out. */
function useTextDigest(text: string) {
  const [state, setState] = useState<{ text: string; digest: string }>();
  const known = digested.get(text);
  useEffect(() => {
    // Held here too: the cache may let it go while the text stays.
    const cached = digested.get(text);
    if (cached !== undefined) {
      setState({ text, digest: cached });
      return;
    }
    let live = true;
    void textDigest(text).then((digest) => {
      digested.set(text, digest);
      for (const old of digested.keys()) {
        if (digested.size <= 16) break;
        digested.delete(old);
      }
      if (live) setState({ text, digest });
    });
    return () => {
      live = false;
    };
  }, [text]);
  return known ?? (state?.text === text ? state.digest : null);
}

/**
 * judge.js's fingerprint and tests.json's digest as typed, each on its own:
 * typing in the tests leaves the code's fingerprint known.
 */
/**
 * What judge.js's `meta` says (docs/judge-square-design.md §1), read from
 * the text as written — a plain object of quoted strings — so the
 * 判定器's name is filled in when the code is pasted, before it ever runs.
 */
export function metaOf(code: string): { name?: string; description?: string } {
  const block = /export\s+const\s+meta\s*=\s*\{([^}]*)\}/.exec(code)?.[1];
  if (!block) return {};
  const field = (key: string) =>
    new RegExp(`(?:^|[\\s,{])${key}\\s*:\\s*(["'])([^"'\\\\]*)\\1`)
      .exec(block)?.[2]
      ?.trim();
  const name = field("name");
  const description = field("description");
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
  };
}

export function useJudgeDigests(code: string, tests: string) {
  return { code: useTextDigest(code), tests: useTextDigest(tests) };
}

/**
 * 部署 (§5): a new version made into a 判定器 and its tests run, or a
 * version deployed before running its tests again. Deploys are counted a
 * day, so the form reads what is left again, after a refusal too.
 */
export function useJudgeCheck(userId: string) {
  const session = useMerchantIdentity(userId);
  const queryClient = useQueryClient();
  const { csrfToken } = useIdentity();
  return useMutation({
    mutationFn: async (input: JudgeCheckInput) => {
      const identity = session.captureIdentity() ?? "";
      try {
        const { check } = await readResponse<{ check: JudgeCheck }>(
          await api.api.judge.check.$post(
            { json: input },
            { headers: { "X-CSRF-Token": csrfToken ?? "" } },
          ),
        );
        return check;
      } finally {
        if (session.isCurrentIdentity(identity)) {
          void queryClient.invalidateQueries({
            queryKey: balanceKeys.hongbao(identity),
          });
          // One's own there says which version it is on, and others (§17).
          void queryClient.invalidateQueries({ queryKey: judgeSquareKey });
          // A deploy makes a 判定器, or a version of one: read again before
          // the deploy is done, so its result and the new version's params
          // show together.
          await queryClient.invalidateQueries({
            queryKey: myJudgesKey(userId),
          });
        }
      }
    },
  });
}

/** 我的判定器 (docs/judge-square-design.md §1): a private read. */
export const myJudgesKey = (userId: string) =>
  ["judge-private", userId, "mine"] as const;
export const myJudgeKey = (userId: string, judgeId: string) =>
  ["judge-private", userId, "mine", judgeId] as const;

/** 我的判定器, the newest first (第 2 步's cards, /judges). */
export function useMyJudges(userId: string | null, enabled = true) {
  return useQuery({
    queryKey: myJudgesKey(userId ?? ""),
    enabled: Boolean(userId) && enabled,
    queryFn: async ({ signal }) =>
      (
        await readResponse<{ items: MyJudge[] }>(
          await api.api.me.judges.$get(undefined, {
            init: { signal, cache: "no-store" },
          }),
        )
      ).items,
  });
}

/** One of mine with every version, what each declares among it. */
export function useMyJudge(userId: string | null, judgeId: string | null) {
  return useQuery({
    queryKey: myJudgeKey(userId ?? "", judgeId ?? ""),
    enabled: Boolean(userId && judgeId),
    queryFn: async ({ signal }) =>
      (
        await readResponse<{ judge: MyJudgeDetail }>(
          await api.api.me.judges[":id"].$get(
            { param: { id: judgeId ?? "" } },
            { init: { signal, cache: "no-store" } },
          ),
        )
      ).judge,
  });
}

/** 判定器广场 (docs/judge-square-design.md §8, §15): anyone may read it. */
export const judgeSquareKey = ["judge-square"] as const;

/**
 * 站长精选 (one list, in the 站长's order) or 大家做的 (最近, 用得最多),
 * twenty a page, this viewer's own marked.
 */
export function useSquareJudges(
  viewerId: string | null,
  tab: "featured" | "all",
  sort: "recent" | "used",
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: [
      ...judgeSquareKey,
      tab,
      tab === "all" ? sort : null,
      viewerId,
    ] as const,
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      readResponse<SquareJudgeList>(
        await fetch(
          `/api/judges?tab=${tab}&sort=${sort}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
          { signal, cache: "no-store" },
        ),
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

const judgePageKey = (judgeId: string, viewerId: string | null) =>
  [...judgeSquareKey, "page", judgeId, viewerId] as const;

/** 判定器页 as this viewer may see it (`own` says it is theirs). */
export function useJudgePage(
  viewerId: string | null,
  judgeId: string,
  enabled = true,
) {
  return useQuery({
    queryKey: judgePageKey(judgeId, viewerId),
    enabled,
    queryFn: async ({ signal }) =>
      (
        await readResponse<{ judge: JudgePage }>(
          await fetch(`/api/judges/${encodeURIComponent(judgeId)}`, {
            signal,
            cache: "no-store",
          }),
        )
      ).judge,
  });
}

/** 判定器页 read once (picking another's 判定器 for a draft, §15.4). */
export async function fetchJudgePage(judgeId: string) {
  return (
    await readResponse<{ judge: JudgePage }>(
      await fetch(`/api/judges/${encodeURIComponent(judgeId)}`, {
        cache: "no-store",
      }),
    )
  ).judge;
}

/** A version's code on another's 判定器页 (版本, opened). It never changes. */
export function useJudgePageCode(judgeId: string, n: number | null) {
  return useQuery({
    queryKey: [...judgeSquareKey, "code", judgeId, n] as const,
    enabled: n !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    queryFn: async ({ signal }) =>
      readResponse<{
        code: string;
        fingerprint: string;
        declarations: JudgeDeclarations | null;
        network: string[] | null;
      }>(
        await fetch(
          `/api/judges/${encodeURIComponent(judgeId)}/versions/${n ?? 0}`,
          { signal, cache: "no-store" },
        ),
      ),
  });
}

const judgeActivitiesQuery = (judgeId: string, viewerId: string | null) => ({
  queryKey: [...judgeSquareKey, "activities", judgeId, viewerId] as const,
  initialPageParam: null as string | null,
  queryFn: async ({
    pageParam,
    signal,
  }: {
    pageParam: string | null;
    signal?: AbortSignal;
  }) =>
    readResponse<DiscoveryList>(
      await fetch(
        `/api/judges/${encodeURIComponent(judgeId)}/activities${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
        { signal, cache: "no-store" },
      ),
    ),
  // 判定器页 waits for it: one failed read, and it goes on without.
  retry: false,
});

/** 用它的红包: those in 红包广场, as it lists them. */
export function useJudgeActivities(
  judgeId: string,
  viewerId: string | null,
  enabled = true,
) {
  return useInfiniteQuery({
    ...judgeActivitiesQuery(judgeId, viewerId),
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

/** 加入判定器广场 and 允许站长选入精选 (§8, §15.4). */
export function useSetJudgeListing(userId: string, judgeId: string) {
  const queryClient = useQueryClient();
  const { csrfToken } = useIdentity();
  return useMutation({
    mutationFn: async (json: JudgeListingInput) =>
      (
        await readResponse<{ judge: MyJudgeDetail }>(
          await api.api.me.judges[":id"].listing.$put(
            { param: { id: judgeId }, json },
            { headers: { "X-CSRF-Token": csrfToken ?? "" } },
          ),
        )
      ).judge,
    onSuccess: (judge) => {
      queryClient.setQueryData(myJudgeKey(userId, judgeId), judge);
      void queryClient.invalidateQueries({
        queryKey: myJudgesKey(userId),
        exact: true,
      });
      void queryClient.invalidateQueries({ queryKey: judgeSquareKey });
    },
  });
}

const judgeBackendsKey = (userId: string, judgeId: string) =>
  [...myJudgeKey(userId, judgeId), "backends"] as const;

/** 后端 (docs/judge-hooks-design.md §3): the sites one of mine uses. */
export function useJudgeBackends(userId: string, judgeId: string) {
  return useQuery({
    queryKey: judgeBackendsKey(userId, judgeId),
    queryFn: async ({ signal }) =>
      (
        await readResponse<{ items: JudgeBackend[] }>(
          await api.api.me.judges[":id"].backends.$get(
            { param: { id: judgeId } },
            { init: { signal, cache: "no-store" } },
          ),
        )
      ).items,
  });
}

/** 停用 and 恢复 of one, for this 判定器 alone. */
export function useSetJudgeBackend(userId: string, judgeId: string) {
  const queryClient = useQueryClient();
  const { csrfToken } = useIdentity();
  const queryKey = judgeBackendsKey(userId, judgeId);
  return useMutation({
    mutationFn: async ({
      move,
      origin,
    }: {
      move: "stop" | "lift";
      origin: string;
    }) =>
      (
        await readResponse<{ items: JudgeBackend[] }>(
          await fetch(
            `/api/me/judges/${encodeURIComponent(judgeId)}/backends/${move}`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-CSRF-Token": csrfToken ?? "",
              },
              body: JSON.stringify({ origin }),
              cache: "no-store",
            },
          ),
        )
      ).items,
    onSuccess: async (items) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, items);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey }),
  });
}

/** 公告 and 过时 (§20): at once, no deploy. */
export function useSetJudgeNotice(userId: string, judgeId: string) {
  const queryClient = useQueryClient();
  const { csrfToken } = useIdentity();
  return useMutation({
    mutationFn: async (json: JudgeNoticeInput) =>
      (
        await readResponse<{ judge: MyJudgeDetail }>(
          await api.api.me.judges[":id"].notice.$put(
            { param: { id: judgeId }, json },
            { headers: { "X-CSRF-Token": csrfToken ?? "" } },
          ),
        )
      ).judge,
    onSuccess: (judge) => {
      queryClient.setQueryData(myJudgeKey(userId, judgeId), judge);
      void queryClient.invalidateQueries({
        queryKey: myJudgesKey(userId),
        exact: true,
      });
      void queryClient.invalidateQueries({ queryKey: judgeSquareKey });
    },
  });
}

/** One of mine, read once (/new?judge=<编号> picks its newest usable version). */
export async function fetchMyJudge(judgeId: string) {
  return (
    await readResponse<{ judge: MyJudgeDetail }>(
      await api.api.me.judges[":id"].$get(
        { param: { id: judgeId } },
        { init: { cache: "no-store" } },
      ),
    )
  ).judge;
}

/**
 * A version's code and tests (判定器页: a version's row opened, and the
 * newest one to 部署新版本 from). Its code never changes.
 */
export function useMyJudgeVersion(
  userId: string,
  judgeId: string,
  n: number | null,
) {
  return useQuery({
    queryKey: myJudgeVersionKey(userId, judgeId, n),
    enabled: n !== null,
    queryFn: () => fetchJudgeVersion(judgeId, n ?? 0),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

const myJudgeVersionKey = (userId: string, judgeId: string, n: number | null) =>
  [...myJudgeKey(userId, judgeId), "version", n] as const;

/**
 * One's own 判定器页 read whole before going to it — its page, 用它的红包,
 * its detail and version `n` (部署新版本's seed) — so it opens at once, not
 * in steps.
 */
export function prefetchOwnJudgePage(
  queryClient: QueryClient,
  userId: string,
  judgeId: string,
  n: number,
) {
  return Promise.all([
    queryClient.prefetchQuery({
      queryKey: judgePageKey(judgeId, userId),
      queryFn: () => fetchJudgePage(judgeId),
    }),
    queryClient.prefetchInfiniteQuery(judgeActivitiesQuery(judgeId, userId)),
    queryClient.prefetchQuery({
      queryKey: myJudgeKey(userId, judgeId),
      queryFn: () => fetchMyJudge(judgeId),
    }),
    queryClient.prefetchQuery({
      queryKey: myJudgeVersionKey(userId, judgeId, n),
      queryFn: () => fetchJudgeVersion(judgeId, n),
      staleTime: Number.POSITIVE_INFINITY,
    }),
  ]);
}

/** 判定器页's settings (§2, §14.4): name, line and 代码公开 together. */
export function useUpdateMyJudge(userId: string, judgeId: string) {
  const queryClient = useQueryClient();
  const { csrfToken } = useIdentity();
  return useMutation({
    mutationFn: async (json: UpdateJudgeInput) =>
      (
        await readResponse<{ judge: MyJudgeDetail }>(
          await api.api.me.judges[":id"].$put(
            { param: { id: judgeId }, json },
            { headers: { "X-CSRF-Token": csrfToken ?? "" } },
          ),
        )
      ).judge,
    onSuccess: (judge) => {
      queryClient.setQueryData(myJudgeKey(userId, judgeId), judge);
      void queryClient.invalidateQueries({
        queryKey: myJudgesKey(userId),
        exact: true,
      });
    },
  });
}

/** 撤回 (judge-square §17): the newest version that has not opened a 红包. */
export function useWithdrawJudgeVersion(userId: string, judgeId: string) {
  const queryClient = useQueryClient();
  const { csrfToken } = useIdentity();
  return useMutation({
    mutationFn: async (n: number) =>
      (
        await readResponse<{ judge: MyJudgeDetail }>(
          await api.api.me.judges[":id"].versions[":n"].withdraw.$post(
            { param: { id: judgeId, n: String(n) } },
            { headers: { "X-CSRF-Token": csrfToken ?? "" } },
          ),
        )
      ).judge,
    onSuccess: (judge) => {
      queryClient.setQueryData(myJudgeKey(userId, judgeId), judge);
      void queryClient.invalidateQueries({
        queryKey: myJudgesKey(userId),
        exact: true,
      });
      void queryClient.invalidateQueries({ queryKey: judgeSquareKey });
    },
  });
}

/** A version's code and tests, to put in a draft (picking it, 换成第 N 版). */
export async function fetchJudgeVersion(judgeId: string, n: number) {
  return readResponse<{
    code: string;
    tests: string;
    versions: JudgeVersions;
    declarations: JudgeDeclarations | null;
  }>(
    await api.api.me.judges[":id"].versions[":n"].$get(
      { param: { id: judgeId, n: String(n) } },
      { init: { cache: "no-store" } },
    ),
  );
}

/**
 * 填表试算 (docs/judge-square-design.md §3.3): check() and explain() on the
 * params as they are filled — not the sender's runs a day.
 */
export async function fillParams(
  csrfToken: string | null | undefined,
  {
    judgeId,
    n,
    ...json
  }: JudgeParamsCheckInput & { judgeId: string; n: number },
) {
  return readResponse<JudgeParamsFill>(
    await api.api.me.judges[":id"].versions[":n"].fill.$post(
      { param: { id: judgeId, n: String(n) }, json },
      { headers: { "X-CSRF-Token": csrfToken ?? "" } },
    ),
  );
}

/** check(params, hongbao) on a version (§3 校验). */
export function useParamsCheck() {
  const { csrfToken } = useIdentity();
  return useMutation({
    mutationFn: async ({
      judgeId,
      n,
      ...json
    }: JudgeParamsCheckInput & { judgeId: string; n: number }) =>
      readResponse<JudgeParamsCheck>(
        await api.api.me.judges[":id"].versions[":n"].check.$post(
          { param: { id: judgeId, n: String(n) }, json },
          { headers: { "X-CSRF-Token": csrfToken ?? "" } },
        ),
      ),
  });
}

/** 试一试 (§6): one judgment, no money, no record. */
export function useJudgeTry() {
  const { csrfToken } = useIdentity();
  return useMutation({
    mutationFn: async ({
      judgeId,
      n,
      ...json
    }: JudgeTryInput & { judgeId: string; n: number }) =>
      readResponse<JudgeTry>(
        await api.api.me.judges[":id"].versions[":n"].try.$post(
          { param: { id: judgeId, n: String(n) }, json },
          { headers: { "X-CSRF-Token": csrfToken ?? "" } },
        ),
      ),
  });
}

/**
 * What a protocol 5 judgment moved for one person (docs/multi-prize-design.md
 * §4.1, §4.2): “+0.50 → 1.20”, in full “+0.50 · 待结算 1.20 LDC”; what it
 * settled them with; 金额没变 for one that added nothing and left them in
 * play: they may have only helped somebody else, and have lost nothing. In
 * a list it says so beside what they still have, so the ones that moved it
 * are told apart at a glance.
 */
export function moveLabel(
  moved: { added: string; pending: string; settled: boolean },
  /** Settled with money: how much. */
  amount: string | undefined,
  full = false,
  /** The 红包's unit: LDC, or its 三方积分's. */
  unit: AmountUnit = LDC_UNIT,
) {
  if (moved.settled)
    return amount ? `结算 ${amountText(amount, unit)}` : "结算，没有领到";
  const added = Number(moved.added);
  const pending = shownAmount(moved.pending, unit).text;
  if (added === 0)
    return Number(moved.pending) === 0
      ? "金额没变"
      : full
        ? `待结算 ${pending} ${unit.unit}`
        : `金额没变，还是 ${pending}`;
  const change = `${added > 0 ? "+" : "−"}${shownAmount(moved.added.replace("-", ""), unit).text}`;
  return full
    ? `${change} · 待结算 ${pending} ${unit.unit}`
    : `${change} → ${pending}`;
}

/**
 * What one did to somebody else, after their name (判定记录 §1.1): “−0.10”,
 * “结算 12.80 LDC”; only the amount where all of them were settled
 * (`settledAll`), said before.
 */
export function otherLabel(
  other: JudgeRecordOther,
  unit: AmountUnit,
  settledAll = false,
) {
  if (other.moved.settled)
    return `${settledAll ? "" : "结算 "}${amountText(other.amount ?? "0.00", unit)}`;
  const added = Number(other.moved.added);
  return `${added > 0 ? "+" : "−"}${shownAmount(other.moved.added.replace("-", ""), unit).text}`;
}

/** 我的记录: the viewer's own; a private read, gone at sign-out. */
export const myJudgmentsKey = (userId: string, activityId: string) =>
  ["claim-private", userId, "judgments", activityId] as const;

/** Reads 我的记录 again, unless it was asked since `began`. */
export function rereadJudgments(
  client: QueryClient,
  userId: string,
  activityId: string,
  began: number,
) {
  const queryKey = myJudgmentsKey(userId, activityId);
  const read = client.getQueryState(queryKey);
  if (read && read.fetchStatus !== "fetching" && read.dataUpdatedAt < began)
    void client.invalidateQueries({ queryKey });
}

/**
 * 我的记录 (05 §3): the viewer's own judged submissions and (protocol 5)
 * others' judgments that moved them, newest first, twenty a page. Read
 * again after each submission (omnibox).
 */
export function useMyJudgments(userId: string, activityId: string) {
  const account = useAccountSession(userId, "session");
  return useInfiniteQuery({
    queryKey: myJudgmentsKey(userId, activityId),
    enabled: Boolean(userId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const identity = account.captureIdentity();
      const list = await readResponse<MyJudgmentList>(
        await fetch(
          `/api/activities/${encodeURIComponent(activityId)}/judgments${pageParam ? `?cursor=${pageParam}` : ""}`,
          { signal, cache: "no-store" },
        ),
      );
      if (!account.isCurrentIdentity(identity))
        throw new DOMException("身份已变化", "AbortError");
      return list;
    },
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

/**
 * 动态 (docs/judge-page-design.md §11.3): every line a 代码判定红包's code
 * wrote, public, newest first, twenty a page; what is pushed meanwhile
 * goes on top (live-state.ts).
 */
export function useAnnouncements(activityId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ["activity-announcements", activityId] as const,
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      readResponse<JudgeAnnouncementList>(
        await fetch(
          `/api/activities/${encodeURIComponent(activityId)}/announcements${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
          { signal, cache: "no-store" },
        ),
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

/**
 * 参与名单 · 挑战 (05 §7): everyone the code judged, public, the latest
 * judged first, twenty a page. Read again when 已判定 moves (the dialog).
 */
export function useChallengers(activityId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: ["activity-challengers", activityId] as const,
    enabled,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      readResponse<JudgeChallengerList>(
        await fetch(
          `/api/activities/${encodeURIComponent(activityId)}/challengers${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
          { signal, cache: "no-store" },
        ),
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

/**
 * 判定记录 (docs/judge-records-design.md): a 代码判定红包's, for its sender.
 * Plain reads (no RPC types): the numbers over it, the timeline by filter,
 * 按人 by sort, and one person's whole record.
 */
const judgeRecordsKey = (userId: string, activityId: string) =>
  ["activity-private", userId, "judge-records", activityId] as const;

const readJson = async <T>(path: string, signal: AbortSignal) =>
  readResponse<T>(await fetch(path, { signal, cache: "no-store" }));

const recordsPath = (activityId: string, rest: string) =>
  `/api/me/activities/${encodeURIComponent(activityId)}/${rest}`;

export function useJudgeRecordFacts(userId: string, activityId: string) {
  return useQuery({
    queryKey: [...judgeRecordsKey(userId, activityId), "facts"],
    queryFn: ({ signal }) =>
      readJson<JudgeRecordFacts>(
        recordsPath(activityId, "judge-facts"),
        signal,
      ),
    retry: false,
    // New submissions are told of, not put in (§1.1): read every 15 s.
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });
}

export function useJudgeTimeline(
  userId: string,
  activityId: string,
  filter: JudgeRecordFilter,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: [...judgeRecordsKey(userId, activityId), "timeline", filter],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readJson<JudgeRecordList>(
        recordsPath(
          activityId,
          `judge-timeline?filter=${filter}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
        ),
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useJudgePeople(
  userId: string,
  activityId: string,
  sort: JudgeRecordPeopleSort,
  /** A part of a 昵称 or 用户名; empty: everyone. */
  q: string,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: [...judgeRecordsKey(userId, activityId), "people", sort, q],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readJson<JudgeRecordPeople>(
        recordsPath(
          activityId,
          `judge-people?sort=${sort}${q ? `&q=${encodeURIComponent(q)}` : ""}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
        ),
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useJudgePersonRecord(
  userId: string,
  activityId: string,
  personId: string | null,
  /** False as the dialog closes: what it shows stays, and is read again. */
  open: boolean,
) {
  return useInfiniteQuery({
    queryKey: [...judgeRecordsKey(userId, activityId), "person", personId],
    enabled: open && personId !== null,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      readJson<JudgeRecordList>(
        recordsPath(
          activityId,
          `judge-people/${encodeURIComponent(personId ?? "")}${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
        ),
        signal,
      ),
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
}

/** 出错记录 (07 §6): its sender's, on the 红包 page. */
export function useCodeFailures(
  userId: string,
  activityId: string,
  enabled: boolean,
) {
  const session = useMerchantIdentity(userId);
  return useQuery({
    queryKey: [
      "merchant-private",
      session.identity,
      "code-failures",
      activityId,
    ],
    enabled: session.enabled && enabled,
    queryFn: async ({ signal }) =>
      session.read<CodeFailureList>(
        await api.api.me.activities[":id"]["code-failures"].$get(
          { param: { id: activityId } },
          { init: { signal, cache: "no-store" } },
        ),
      ),
    refetchInterval: 30_000,
  });
}

/** 下载完整记录: the sender's file for the kit's npm run replay. */
export const judgeRecordsUrl = (activityId: string) =>
  `/api/me/activities/${encodeURIComponent(activityId)}/judge-records`;

/** What a draft's code carries to /judges/new (§16.3): this tab's only. */
export type CarriedJudge = {
  name: string;
  description: string;
  code: string;
  tests: string;
};

const CARRIED = "hb.judge-new";

export function carryNewJudge(judge: CarriedJudge) {
  try {
    sessionStorage.setItem(CARRIED, JSON.stringify(judge));
  } catch {
    // Not kept: /judges/new opens empty.
  }
}

/** Read as /judges/new opens; cleared once it has (clearNewJudge). */
export function peekNewJudge(): CarriedJudge | null {
  try {
    const read: unknown = JSON.parse(sessionStorage.getItem(CARRIED) ?? "null");
    if (typeof read !== "object" || read === null) return null;
    const { name, description, code, tests } = read as Record<string, unknown>;
    return typeof name === "string" &&
      typeof description === "string" &&
      typeof code === "string" &&
      typeof tests === "string"
      ? { name, description, code, tests }
      : null;
  } catch {
    return null;
  }
}

export function clearNewJudge() {
  try {
    sessionStorage.removeItem(CARRIED);
  } catch {
    // Nothing kept.
  }
}
