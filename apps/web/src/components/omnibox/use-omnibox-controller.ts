import {
  type ActivityPasswords,
  type ClaimActivityInput,
  type ClaimResult,
  judgeAnswerSchema,
  type MyJudgment,
  type PageIdentity,
  passwordSchema,
} from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useSetAtom, useStore } from "jotai";
import { useCallback } from "react";
import {
  ActivityRequestError,
  activityKeys,
  type PublicActivityDetail,
  readResponse,
  refused,
} from "../../lib/activities";
import { passwordKey, useSolvePassword } from "../../lib/activity-passwords";
import { activityCode, linkParamOn } from "../../lib/activity-route";
import { attemptCooldownRemainingMs } from "../../lib/attempt-cooldown";
import {
  type SessionResponse,
  sessionQueryKey,
  sessionScope,
} from "../../lib/auth";
import { useCachedQueryData } from "../../lib/cached-query";
import { noteBlocked, noteOutOfScope } from "../../lib/claim-scope";
import { useClaimReward } from "../../lib/claims";
import {
  type Command,
  featuresOf,
  gateFor,
  matchCommands,
  roleOf,
} from "../../lib/commands";
import {
  exchangeContextAtom,
  topicActivitiesQuery,
  useGlobalRedemptionDiscovery,
} from "../../lib/discovery";
import { haptic, hapticForTone } from "../../lib/haptics";
import { askHumanCheck, endHumanCheck } from "../../lib/human-check";
import { myJudgmentsKey } from "../../lib/judge";
import { judgeEntry } from "../../lib/judge-entry";
import { askJudgeNotices, endJudgeNotices } from "../../lib/judge-notices";
import { liveQueuedAtom } from "../../lib/live-state";
import { maintenanceAtom } from "../../lib/maintenance";
import { closeOverlay, openOverlay, switchOverlay } from "../../lib/overlay";
import { pageStanding } from "../../lib/page-standing";
import {
  askPagePermission,
  notFilled,
  notIdentified,
  notJudged,
  type PageFillResult,
  type PageIdentityResult,
  type PageSubmitResult,
} from "../../lib/page-submit";
import {
  type ParticipationCache,
  participationKey,
} from "../../lib/participation-cache";
import { inspectPassword } from "../../lib/password-rules";
import {
  type RedemptionIntentOperation,
  redemptionIntentAtom,
  rewardAnimationAtom,
} from "../../lib/redemption-intent";
import { openingLabel } from "../../lib/roster-time";
import { detectScheme, type EntryScheme } from "../../lib/scheme";
import { askSelfClaim, type SelfClaimKind } from "../../lib/self-claim";
import { sessionUserOf, useSessionUser } from "../../lib/session";
import { verifyNoticeAtom } from "../../lib/store";
import { sdkUnitOf } from "../../lib/units";
import { useBefore } from "../../lib/use-before";
import { phoneLikeNow } from "../shell/window-info";
import { omniboxElements } from "./elements";
import {
  editDraftAtom,
  judgingAtom,
  messageAtom,
  mismatchAtom,
  type OmniMessage,
  pastedPasswordAtom,
  pendingAtom,
  type Scope,
  type ScopeOffer,
  scopeAtom,
  startDraftAtom,
  unconfirmedAtom,
  withClaim,
} from "./state";

export { omniboxElements };

export type Destination =
  | { to: "/" }
  | {
      to: "activity";
      id: string;
      /** The 链接参数 its address came with (?p=), kept in the address. */
      param?: string | null;
    }
  | { to: "/🔑/$resultId"; resultId: string }
  | { to: "/💬/$topicId/$postNumber"; topicId: string; postNumber: number }
  | { to: NonNullable<Command["path"]> };

/**
 * A 代码判定 answer as its row in 我的提交 will read (judge/mine.ts): the
 * reply, what was paid and why it differs, and (protocol 5) what it moved.
 */
function answerOf(
  result: ClaimResult,
): Pick<MyJudgment, "message" | "amount" | "note" | "moved"> {
  if (result.result === "claimed") {
    const { amount, judge } = result.claim;
    return {
      amount,
      ...(judge?.message ? { message: judge.message } : {}),
      ...(judge?.note ? { note: judge.note } : {}),
    };
  }
  if (result.result === "rejected")
    return result.message ? { message: result.message } : {};
  if (result.result !== "judged") return {};
  const claim = result.settled?.claim;
  return {
    ...(result.message ? { message: result.message } : {}),
    moved: { ...result.moved, settled: Boolean(result.settled) },
    ...(claim ? { amount: claim.amount } : {}),
  };
}

export function focusOmniboxInput(select = false) {
  const input = omniboxElements.input;
  if (!input) return;
  input.focus({ preventScroll: true });
  if (select) input.select();
  else input.setSelectionRange(input.value.length, input.value.length);
}

export { useCooldownSeconds } from "./cooldown";

/**
 * What the viewer could do with a 口令 inside this 红包 right now: claim
 * into it (not taken part, still running), or verify more of its 口令
 * (took part, some still hidden; the 口令区's 验证其他口令 rule). Never on
 * the sender's own 红包, or on a draft that is not the viewer's. Read from
 * what the 红包 page has already loaded.
 */
export function useScopeOffer(activityId: string | null): ScopeOffer {
  const user = useSessionUser();
  const id = activityId ?? "";
  const userId = user?.id ?? null;
  const detail = useCachedQueryData<PublicActivityDetail>(
    activityId ? activityKeys.public(id, userId) : null,
  );
  const participation = useCachedQueryData<ParticipationCache>(
    activityId && userId ? participationKey(userId, id) : null,
  );
  const passwords = useCachedQueryData<ActivityPasswords>(
    activityId && userId ? passwordKey(userId, id) : null,
  );
  const activity = detail?.activity;
  const deadline = activity?.draw?.deadlineAt ?? activity?.deadlineAt;
  // One re-render when it closes, which takes the offer away.
  useBefore(deadline ? Date.parse(deadline) : 0);
  if (!user || !activity || activity.status !== "active") return null;
  if (activity.author.id === user.id) return null;
  // 代码判定: submit to its code until taken part; nothing to verify after.
  // Paused (its code failing, or 商户余额不足), as the seal says: nothing
  // to submit (sweep 2026-11-21, F5). Nor where nothing is typed: played in
  // its page alone, or not taken part in yet (lib/judge-entry.ts).
  if (activity.participationMode === "code")
    return participation?.claim ||
      judgeEntry(
        activity.judge,
        Boolean(activity.page),
        participation?.standing != null,
      ) !== "type" ||
      activity.judge?.paused ||
      activity.fundsPaused ||
      (deadline && Date.parse(deadline) <= Date.now())
      ? null
      : { id: activity.id, purpose: "code" };
  if ((activity.participationMode ?? "password") !== "password") return null;
  const taken = Boolean(participation?.claim || participation?.registration);
  if (!taken)
    return deadline && Date.parse(deadline) <= Date.now()
      ? null
      : { id: activity.id, purpose: "claim" };
  return passwords?.canSolve && passwords.hiddenCount > 0
    ? { id: activity.id, purpose: "verify", hidden: passwords.hiddenCount }
    : null;
}

/**
 * Bumped by 回到起始页: on the start page it navigates nowhere, so a lookup
 * still on its way learns from this that it was abandoned.
 */
let startedOver = 0;

export function useOmniboxController() {
  const store = useStore();
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useSessionUser();
  const csrfToken =
    queryClient.getQueryData<SessionResponse>(sessionQueryKey)?.csrfToken ?? "";
  const discovery = useGlobalRedemptionDiscovery(user?.id ?? "", csrfToken);
  const claim = useClaimReward(user?.id ?? "", csrfToken);
  const solve = useSolvePassword(user?.id ?? "", csrfToken);
  const overlayOpen = useLocation({
    select: (location) =>
      Boolean(location.state.omnibox || location.state.panel),
  });
  const setMessage = useSetAtom(messageAtom);

  const leaveTo = useCallback(
    (destination: Destination, forceReplace?: boolean) => {
      // Never leave an overlay entry behind: back must not reopen it.
      const { state } = router.history.location;
      const replace = forceReplace ?? Boolean(state.omnibox || state.panel);
      switch (destination.to) {
        case "/":
          return navigate({ to: "/", replace });
        case "activity":
          return navigate({
            to: "/🧧/$code",
            params: { code: activityCode(destination.id) },
            search: destination.param ? { p: destination.param } : {},
            replace,
          });
        case "/🔑/$resultId":
          return navigate({
            to: "/🔑/$resultId",
            params: { resultId: destination.resultId },
            replace,
          });
        case "/💬/$topicId/$postNumber":
          return navigate({
            to: "/💬/$topicId/$postNumber",
            params: {
              topicId: destination.topicId,
              postNumber: String(destination.postNumber),
            },
            replace,
          });
        default:
          return navigate({ to: destination.to, replace });
      }
    },
    [navigate, router],
  );

  const openAccount = useCallback(() => {
    // From the expanded box, swap its entry for the card instead of stacking.
    switchOverlay(router, { panel: "account" });
  }, [router]);

  /** The box's 作用域, in its history entry as well while it is open. */
  const rescope = useCallback(
    (scope: Scope) => {
      store.set(scopeAtom, scope);
      const { href, state } = router.history.location;
      if (state.omnibox)
        router.history.replace(href, { ...state, omniScope: scope });
    },
    [router, store],
  );

  const expand = useCallback(
    (scope: Scope, initial = "") => {
      store.set(editDraftAtom, initial);
      store.set(messageAtom, null);
      rescope(scope);
      // Focus synchronously inside the user gesture so phones open the keyboard.
      omniboxElements.input?.focus({ preventScroll: true });
      if (!router.history.location.state.omnibox)
        openOverlay(router, { omnibox: "expanded", omniScope: scope });
    },
    [rescope, router, store],
  );

  const collapse = useCallback(() => closeOverlay(router), [router]);

  /** Run a "/" command: navigate, or open the card when it needs an account. */
  const runCommand = useCallback(
    async (command: Command) => {
      const role = roleOf(sessionUserOf(queryClient));
      store.set(messageAtom, null);
      if (!command.path || gateFor(command, role)) {
        openAccount();
        return;
      }
      const fromStart = router.state.location.pathname === "/";
      await leaveTo({ to: command.path });
      if (fromStart) store.set(startDraftAtom, "");
    },
    [leaveTo, openAccount, queryClient, router, store],
  );

  const guard = useCallback(() => {
    if (!sessionUserOf(queryClient)) {
      // In 维护模式 nobody can sign in: say why instead.
      store.set(
        messageAtom,
        store.get(maintenanceAtom)
          ? { tone: "warning", text: "系统维护中，请稍后再试。" }
          : { tone: "warning", text: "请先登录。", action: "login" },
      );
      return false;
    }
    return true;
  }, [queryClient, store]);

  /**
   * A 口令 looked up across every 红包 (the start page, or the box without
   * a scope). One match opens it and claims there with the same submission;
   * several go to /🔑/<result>; none says so. An answer that was lost keeps
   * the submission, and 再次确认 sends exactly it again (no new attempt).
   */
  const runDiscover = useCallback(
    async (password: string, fromExpanded: boolean) => {
      if (!inspectPassword(password).valid) return;
      const checked = passwordSchema.safeParse(password);
      if (!checked.success || store.get(pendingAtom)) return;
      if (!guard()) return;
      const account = sessionUserOf(queryClient);
      if (!account) return;
      const lookup = store.get(unconfirmedAtom).lookup;
      const retrying = lookup?.password === password;
      if (!retrying && attemptCooldownRemainingMs(account.id) > 0) return;
      const submission = {
        submissionId:
          retrying && lookup ? lookup.submissionId : crypto.randomUUID(),
        password: checked.data,
      };
      const href = router.history.location.href;
      const round = startedOver;
      store.set(pendingAtom, true);
      store.set(messageAtom, null);
      store.set(redemptionIntentAtom, null);
      store.set(exchangeContextAtom, null);
      const stale = () =>
        router.history.location.href !== href ||
        round !== startedOver ||
        sessionUserOf(queryClient)?.id !== account.id;
      try {
        const result = await discovery.mutateAsync(submission);
        store.set(pendingAtom, false);
        store.set(unconfirmedAtom, {
          ...store.get(unconfirmedAtom),
          lookup: null,
        });
        // Drop late results once the user has navigated elsewhere, started
        // over on the start page, or changed account.
        if (stale()) return;
        const selected =
          result.selectedActivityId ??
          (result.result === "single" ? (result.items[0]?.id ?? null) : null);
        store.set(exchangeContextAtom, {
          userId: account.id,
          sessionScope: sessionScope(
            queryClient.getQueryData<SessionResponse>(sessionQueryKey),
          ),
          password: submission.password,
          submission,
          claimSubmissionId: result.claimSubmissionId,
          resultId: result.id,
          state: "resolved",
          selectedActivityId: selected,
        });
        if (selected) {
          // The claim continues the same attempt on the 红包 page, unless the
          // lookup already finished it.
          if (!result.claimResult)
            store.set(redemptionIntentAtom, {
              userId: account.id,
              activityId: selected,
              operation: {
                submissionId: result.claimSubmissionId,
                discoveryId: result.id,
                password: submission.password,
              },
            });
          await leaveTo(
            { to: "activity", id: selected },
            fromExpanded || undefined,
          );
          return;
        }
        if (result.result === "multiple" && result.items.length > 0) {
          await leaveTo(
            { to: "/🔑/$resultId", resultId: result.id },
            fromExpanded || undefined,
          );
          return;
        }
        // Lookups skip 红包 whose 首页领取 is off: say so as the one who
        // wants to claim would ask it, and where they all are (02 §6).
        store.set(messageAtom, {
          tone: "neutral",
          text: "未匹配到红包，可能是关闭了首页领取。去红包广场找到它，在红包页输入口令。",
          terms: [
            { words: "关闭了首页领取", term: "首页领取" },
            { words: "红包广场", action: "square" },
          ],
        });
        haptic("error");
        store.set(mismatchAtom, (count) => count + 1);
      } catch (error) {
        store.set(pendingAtom, false);
        if (stale()) return;
        if (error instanceof ActivityRequestError && error.status === 429) {
          store.set(unconfirmedAtom, {
            ...store.get(unconfirmedAtom),
            lookup: null,
          });
          store.set(messageAtom, {
            tone: "warning",
            text: "尝试过于频繁，请稍后再试。",
          });
          return;
        }
        if (error instanceof ActivityRequestError && error.status === 401) {
          store.set(unconfirmedAtom, {
            ...store.get(unconfirmedAtom),
            lookup: null,
          });
          store.set(messageAtom, {
            tone: "warning",
            text: "登录已失效，请重新登录。",
            action: "login",
          });
          return;
        }
        // No answer, or the server failed: the lookup may have happened.
        // Keep it, so 再次确认 asks about the same submission.
        if (!refused(error)) {
          store.set(unconfirmedAtom, {
            ...store.get(unconfirmedAtom),
            lookup: {
              password: submission.password,
              submissionId: submission.submissionId,
            },
          });
          store.set(messageAtom, {
            tone: "warning",
            text: "还没收到查找结果，请点“再次确认”再查一次。",
          });
          return;
        }
        store.set(unconfirmedAtom, {
          ...store.get(unconfirmedAtom),
          lookup: null,
        });
        store.set(messageAtom, { tone: "warning", text: error.message });
      }
    },
    [discovery, guard, leaveTo, queryClient, router, store],
  );

  /** A post link: its one 红包 opens; several go to /💬/<topic>/<post>. */
  const runTopic = useCallback(
    async (
      scheme: Extract<EntryScheme, { kind: "topic" }>,
      fromExpanded: boolean,
    ) => {
      if (store.get(pendingAtom)) return;
      const href = router.history.location.href;
      const round = startedOver;
      store.set(pendingAtom, true);
      store.set(messageAtom, null);
      try {
        const list = await queryClient.fetchQuery(
          topicActivitiesQuery(
            scheme.topicId,
            scheme.postNumber,
            sessionUserOf(queryClient)?.id ?? null,
          ),
        );
        store.set(pendingAtom, false);
        if (router.history.location.href !== href || round !== startedOver)
          return;
        const [only] = list.items;
        if (!only) {
          store.set(messageAtom, {
            tone: "neutral",
            text: "这个帖子里还没有红包。",
          });
          return;
        }
        if (list.items.length === 1 && !list.nextCursor) {
          await leaveTo(
            { to: "activity", id: only.id },
            fromExpanded || undefined,
          );
          return;
        }
        await leaveTo(
          {
            to: "/💬/$topicId/$postNumber",
            topicId: scheme.topicId,
            postNumber: scheme.postNumber,
          },
          fromExpanded || undefined,
        );
      } catch {
        store.set(pendingAtom, false);
        if (router.history.location.href !== href || round !== startedOver)
          return;
        store.set(messageAtom, {
          tone: "warning",
          text: "没能读取这个帖子里的红包，请稍后再试。",
        });
      }
    },
    [leaveTo, queryClient, router, store],
  );

  /** Enter / action button on the start page or for a global lookup. */
  const submit = useCallback(
    async (raw: string, fromExpanded: boolean) => {
      const scheme = detectScheme(raw, window.location.origin);
      if (scheme.kind === "empty") return;
      if (scheme.kind === "command") {
        const user = sessionUserOf(queryClient);
        const [top] = matchCommands(
          scheme.query,
          roleOf(user),
          featuresOf(user),
        );
        if (top) await runCommand(top);
        return;
      }
      if (
        scheme.kind === "uuid" ||
        scheme.kind === "emoji" ||
        scheme.kind === "link"
      ) {
        store.set(messageAtom, null);
        // A 口令 that came with the pasted address (02 §6): the 红包 page
        // takes it as soon as it opens, as after a single match.
        const pasted = store.get(pastedPasswordAtom);
        store.set(pastedPasswordAtom, null);
        const account = sessionUserOf(queryClient);
        if (pasted?.activityId === scheme.activityId && account)
          store.set(redemptionIntentAtom, {
            userId: account.id,
            activityId: scheme.activityId,
            operation: {
              submissionId: crypto.randomUUID(),
              password: pasted.password,
            },
          });
        await leaveTo(
          { to: "activity", id: scheme.activityId, param: scheme.param },
          fromExpanded || undefined,
        );
        return;
      }
      if (scheme.kind === "topic") {
        await runTopic(scheme, fromExpanded);
        return;
      }
      await runDiscover(raw, fromExpanded);
    },
    [leaveTo, queryClient, runCommand, runDiscover, runTopic, store],
  );

  /** A timed draw is signed up for; anything else is claimed. */
  const verbOf = useCallback(
    (activityId: string) =>
      queryClient.getQueryData<PublicActivityDetail>(
        activityKeys.public(activityId, sessionUserOf(queryClient)?.id ?? null),
      )?.activity.reward?.mode === "timed_draw"
        ? "报名"
        : "领取",
    [queryClient],
  );
  /**
   * 自领 (docs/self-claim-design.md): the 红包 is the one asking's own, and
   * what taking part in it comes to; null for another's.
   */
  const ownOf = useCallback(
    (activityId: string, userId: string): SelfClaimKind | null => {
      const activity = queryClient.getQueryData<PublicActivityDetail>(
        activityKeys.public(activityId, userId),
      )?.activity;
      if (activity?.author.id !== userId) return null;
      return activity.reward?.mode === "timed_draw"
        ? "draw"
        : activity.quantity?.mode === "pool"
          ? "pool"
          : "share";
    },
    [queryClient],
  );

  // 代码判定 (02 §4 判定中): the card of the one on its way is let go only
  // if it is still that one (another may have followed).
  const dropJudging = useCallback(
    (id: string) => {
      if (store.get(judgingAtom)?.id === id) store.set(judgingAtom, null);
    },
    [store],
  );
  // Judged: the card shows the answer at once (to the page as well), and
  // 我的提交 is read behind it; read, the same row takes its place
  // (programmable-hongbao §3 热点, 2026-11-01: it used to wait for that read).
  const showAnswer = useCallback(
    (userId: string, activityId: string, id: string, result: ClaimResult) => {
      const current = store.get(judgingAtom);
      if (current?.id === id)
        store.set(judgingAtom, { ...current, answer: answerOf(result) });
      void queryClient
        .invalidateQueries({ queryKey: myJudgmentsKey(userId, activityId) })
        .finally(() => dropJudging(id));
    },
    [dropJudging, queryClient, store],
  );

  /**
   * Taken part already, in another tab or as an answer was lost: where they
   * stand is read again, so 开 says what comes next.
   */
  const noteJoined = useCallback(
    (userId: string, activityId: string, error: unknown) => {
      if (
        error instanceof ActivityRequestError &&
        (error.code === "ALREADY_JOINED" || error.code === "NOT_JOINED")
      )
        void queryClient.invalidateQueries({
          queryKey: participationKey(userId, activityId),
          exact: true,
        });
    },
    [queryClient],
  );

  /**
   * Sends a claim; a 红包 whose sender asks for a human check answers
   * HUMAN_CHECK_REQUIRED first (and once more if a token fails), so the
   * same submission goes again with a Turnstile token from the dialog. One
   * whose 判定器 calls people back answers JUDGE_NOTICES to someone's first
   * (docs/judge-wake-design.md §4): it goes again with the 微通知 they set
   * aside, `waits` told while they are asked. Which dialog, when it was
   * closed or the page moved on meanwhile.
   */
  const claimWithChecks = useCallback(
    async (
      activityId: string,
      input: ClaimActivityInput,
      stale: () => boolean,
      waits: (asked: boolean) => void = () => {},
    ): Promise<ClaimResult | "human_check" | "notices"> => {
      try {
        for (let round = 0; ; round += 1) {
          try {
            return await claim.mutateAsync({ id: activityId, input });
          } catch (error) {
            const asked =
              error instanceof ActivityRequestError &&
              error.code === "JUDGE_NOTICES" &&
              error.judgeNotices;
            if (asked && input.participationMode === "code" && !stale()) {
              // A human check already passed was for that sending alone.
              endHumanCheck(store);
              const { humanToken: _, notices: __, ...submission } = input;
              waits(true);
              if (!(await askJudgeNotices(store, { ...asked, activityId })))
                return "notices";
              if (stale()) return "notices";
              waits(false);
              input = { ...submission, notices: asked.need };
              round = -1;
              continue;
            }
            if (
              !(error instanceof ActivityRequestError) ||
              error.code !== "HUMAN_CHECK_REQUIRED" ||
              !error.humanCheck ||
              round >= 2 ||
              stale()
            )
              throw error;
            endJudgeNotices(store);
            const account = sessionUserOf(queryClient);
            const read = account
              ? queryClient.getQueryData<PublicActivityDetail>(
                  activityKeys.public(activityId, account.id),
                )
              : undefined;
            const token = await askHumanCheck(store, {
              challenge: error.humanCheck,
              author: read?.activity.author.username || null,
              again: round > 0,
            });
            if (!token || stale()) return "human_check";
            input = { ...input, humanToken: token };
          }
        }
      } finally {
        // Passed, or agreed, the dialog waited for this answer.
        endHumanCheck(store);
        endJudgeNotices(store);
      }
    },
    [claim, queryClient, store],
  );

  /**
   * 领取 or 报名 inside one 红包: with a 口令, or none for a 红包 that needs
   * none, or (`code`) what is typed for a 代码判定红包's code to judge, sent
   * as it is, null to take part (参加). A submission whose answer was lost is sent again as it was
   * (重试原提交); a lookup's single match continues with the lookup's own
   * submission. Only a new attempt waits for the cooldown.
   */
  const redeemIn = useCallback(
    async (
      activityId: string,
      password: string | null,
      options: { operation?: RedemptionIntentOperation; code?: boolean } = {},
    ) => {
      if (store.get(pendingAtom)) return;
      const code = options.code === true;
      if (password !== null && !code && !inspectPassword(password).valid)
        return;
      if (!guard()) return;
      const account = sessionUserOf(queryClient);
      if (!account) return;
      const verb = verbOf(activityId);
      const previous = store.get(unconfirmedAtom).claims[activityId];
      const retrying = previous?.password === (password ?? "");
      // 链接参数 (docs/liebian-design.md §1): the page's ?p=, for the code.
      const link = code ? linkParamOn(router, activityId) : null;
      let input: ClaimActivityInput;
      if (options.operation) input = options.operation;
      else if (retrying && previous)
        input = code
          ? {
              participationMode: "code",
              submissionId: previous.submissionId,
              ...(password === null
                ? { input: "", join: true as const }
                : { input: password }),
              ...(link ? { link } : {}),
            }
          : password === null
            ? {
                participationMode: "direct",
                submissionId: previous.submissionId,
              }
            : { submissionId: previous.submissionId, password };
      else {
        if (attemptCooldownRemainingMs(account.id) > 0) return;
        if (code && password === null)
          input = {
            participationMode: "code",
            submissionId: crypto.randomUUID(),
            input: "",
            join: true,
            ...(link ? { link } : {}),
          };
        else if (code) {
          // One line, 1–200 字, ends trimmed (02 §4): said in the box.
          const checked = judgeAnswerSchema.safeParse(password ?? "");
          if (!checked.success) {
            store.set(messageAtom, {
              activityId,
              tone: "warning",
              text: checked.error.issues[0]?.message ?? "请检查输入",
            });
            return;
          }
          input = {
            participationMode: "code",
            submissionId: crypto.randomUUID(),
            input: checked.data,
            ...(link ? { link } : {}),
          };
        } else if (password === null)
          input = {
            participationMode: "direct",
            submissionId: crypto.randomUUID(),
          };
        else {
          const checked = passwordSchema.safeParse(password);
          if (!checked.success) return;
          input = { submissionId: crypto.randomUUID(), password: checked.data };
        }
      }
      // 自领: asked once for each 红包 before it is sent (not for a retry
      // of it); 返回 sends nothing and leaves the box as it was.
      const own = retrying ? null : ownOf(activityId, account.id);
      if (own && !(await askSelfClaim(store, activityId, own))) return;
      const href = router.history.location.href;
      const stale = () =>
        router.history.location.href !== href ||
        sessionUserOf(queryClient)?.id !== account.id;
      store.set(pendingAtom, true);
      store.set(messageAtom, null);
      store.set(rewardAnimationAtom, {
        activityId,
        token: input.submissionId,
      });
      // 代码判定 (02 §4 判定中): what was typed leaves the box for its card
      // at once, and comes back if the code never judges it.
      const typed = password ?? "";
      let judged = false;
      const setJudging = () => {
        if (!code || !("input" in input)) return;
        store.set(judgingAtom, {
          activityId,
          id: input.submissionId,
          input: input.input,
          at: Date.now(),
        });
        if (store.get(editDraftAtom) === typed) store.set(editDraftAtom, "");
      };
      const takeBack = () => {
        dropJudging(input.submissionId);
        if (!stale() && store.get(editDraftAtom) === "")
          store.set(editDraftAtom, typed);
      };
      setJudging();
      const say = (message: OmniMessage) => {
        hapticForTone(message.tone);
        store.set(messageAtom, { activityId, ...message });
      };
      try {
        const result = await claimWithChecks(
          activityId,
          input,
          stale,
          // Nothing is judged while they are asked: what they typed waits
          // in the box.
          (asked) => (asked ? takeBack() : setJudging()),
        );
        if (typeof result === "string") {
          // Asked for 微通知, so not judged before either (a replay is
          // answered first): nothing is left to try again.
          if (result === "notices")
            store.set(
              unconfirmedAtom,
              withClaim(store.get(unconfirmedAtom), activityId, null),
            );
          if (!stale())
            say({
              tone: "neutral",
              text:
                result === "notices"
                  ? "没有预留微通知，这次没有提交。"
                  : `没有完成人机验证，这次没有${verb}。`,
            });
          return;
        }
        store.set(
          unconfirmedAtom,
          withClaim(store.get(unconfirmedAtom), activityId, null),
        );
        if (stale()) return;
        if (
          result.result === "claimed" ||
          (result.result === "judged" && result.settled?.claim)
        )
          store.set(rewardAnimationAtom, {
            activityId,
            token: input.submissionId,
            landed: true,
          });
        // 代码判定: its card turns into the answer at once, and 我的提交
        // (05 §3) is read again behind it.
        judged =
          code &&
          (result.result === "claimed" ||
            result.result === "rejected" ||
            result.result === "judged");
        if (judged)
          showAnswer(account.id, activityId, input.submissionId, result);
        switch (result.result) {
          case "claimed":
          case "registered":
            // A 🐟额红包's share opens 🐟额 to a first-timer: its entry
            // comes with the session (balance-design §14).
            if (
              result.result === "claimed" &&
              result.claim.activity.funding === "balance"
            )
              void queryClient.invalidateQueries({
                queryKey: sessionQueryKey,
              });
            if (router.history.location.state.omnibox) collapse();
            return;
          case "already_claimed":
            say({ tone: "neutral", text: "你已领过这个红包。" });
            return;
          // 取消排队 (docs/claim-capacity-design.md §3 第 1 期).
          case "cancelled":
            say({ tone: "neutral", text: "已取消排队，这次没有领取。" });
            return;
          case "already_registered":
            say({
              tone: "neutral",
              text: "你已报名过这个红包，再次报名不会增加中奖机会。",
            });
            return;
          case "incorrect":
            say({ tone: "danger", text: "口令不正确。", action: "global" });
            store.set(mismatchAtom, (count) => count + 1);
            return;
          // 代码判定 said no: its reply heads the record under the box (02
          // §4), which says it aloud too; the box empties for the next try.
          case "rejected":
            hapticForTone("danger");
            if (store.get(editDraftAtom) === (password ?? ""))
              store.set(editDraftAtom, "");
            return;
          // Protocol 5 (docs/multi-prize-design.md §4.1): judged, its reply
          // and what it moved head the record under the box; settled with
          // money, it is a claim like any other.
          case "judged": {
            const claim = result.settled?.claim;
            if (claim) {
              if (claim.activity.funding === "balance")
                void queryClient.invalidateQueries({
                  queryKey: sessionQueryKey,
                });
              if (router.history.location.state.omnibox) collapse();
              return;
            }
            const added = Number(result.moved.added);
            hapticForTone(added > 0 ? "success" : added < 0 ? "danger" : "");
            if (store.get(editDraftAtom) === (password ?? ""))
              store.set(editDraftAtom, "");
            return;
          }
          case "draft": {
            // 定时开放: when it opens (scheduled-opening §6).
            const at = queryClient.getQueryData<PublicActivityDetail>(
              activityKeys.public(activityId, account.id),
            )?.activity.scheduledOpenAt;
            say({
              tone: "neutral",
              text: at
                ? `红包 ${openingLabel(Date.parse(at))} 开放，暂时不能${verb}。`
                : `红包还没开放，暂时不能${verb}。`,
            });
            return;
          }
          default:
            say({ tone: "neutral", text: "红包已结束。" });
        }
      } catch (error) {
        if (stale()) return;
        // 代码判定: its code failed or waits; nothing was written or counted.
        if (
          error instanceof ActivityRequestError &&
          (error.code === "JUDGE_FAILED" ||
            error.code === "JUDGE_UNAVAILABLE" ||
            error.code === "JUDGE_WAKING" ||
            error.code === "CODE_PAUSED" ||
            error.code === "CODE_BUSY")
        ) {
          store.set(
            unconfirmedAtom,
            withClaim(store.get(unconfirmedAtom), activityId, null),
          );
          say({ tone: "warning", text: error.message });
          if (error.code === "CODE_PAUSED")
            void queryClient.invalidateQueries({
              queryKey: activityKeys.public(activityId, account.id),
            });
          return;
        }
        if (error instanceof ActivityRequestError && error.status === 429) {
          store.set(
            unconfirmedAtom,
            withClaim(store.get(unconfirmedAtom), activityId, null),
          );
          say({ tone: "warning", text: "尝试过于频繁，请稍后再试。" });
          return;
        }
        if (error instanceof ActivityRequestError && error.status === 401) {
          say({
            tone: "warning",
            text: "登录已失效，请重新登录。",
            action: "login",
          });
          return;
        }
        // 领取范围: outside it, nothing was written; the 红包 says who may.
        if (
          error instanceof ActivityRequestError &&
          error.code === "NOT_IN_SCOPE"
        ) {
          store.set(
            unconfirmedAtom,
            withClaim(store.get(unconfirmedAtom), activityId, null),
          );
          noteOutOfScope(store, activityId);
          return;
        }
        // 黑名单 (docs/claim-blocklist-design.md §3): the same, told so.
        if (
          error instanceof ActivityRequestError &&
          error.code === "CLAIM_BLOCKED"
        ) {
          store.set(
            unconfirmedAtom,
            withClaim(store.get(unconfirmedAtom), activityId, null),
          );
          noteBlocked(store, activityId);
          void queryClient.invalidateQueries({
            queryKey: participationKey(account.id, activityId),
            exact: true,
          });
          return;
        }
        // Tokens kept failing: nothing was written, so nothing to retry.
        if (
          error instanceof ActivityRequestError &&
          error.code === "HUMAN_CHECK_REQUIRED"
        ) {
          say({ tone: "warning", text: "人机验证没有通过，请稍后再试。" });
          return;
        }
        // No answer, or the server failed: it may have gone through. Keep
        // the submission, so 重试原提交 asks about exactly it.
        if (!refused(error)) {
          store.set(
            unconfirmedAtom,
            withClaim(store.get(unconfirmedAtom), activityId, {
              password: password ?? "",
              submissionId: input.submissionId,
            }),
          );
          say({
            tone: "warning",
            text: `还没收到这次${verb}的结果。点“重试原提交”再发一次，不会重复${verb}。`,
          });
          return;
        }
        store.set(
          unconfirmedAtom,
          withClaim(store.get(unconfirmedAtom), activityId, null),
        );
        noteJoined(account.id, activityId, error);
        say({ tone: "warning", text: error.message });
      } finally {
        store.set(pendingAtom, false);
        // Its answer is in, whatever it was: no longer waiting in line.
        if (!code)
          store.set(liveQueuedAtom, (queued) =>
            queued?.id === activityId ? null : queued,
          );
        if (code && !judged) takeBack();
      }
    },
    [
      claimWithChecks,
      collapse,
      dropJudging,
      guard,
      noteJoined,
      ownOf,
      queryClient,
      router,
      showAnswer,
      store,
      verbOf,
    ],
  );

  /**
   * 网页替你提交 (docs/judge-page-design.md §3.3, §11.8): `hb.submit()` from
   * a 代码判定红包's 附带网页, or `hb.join()` (null: 参加, docs/judge-hooks-
   * design.md §2), asked once per 红包 and site, then sent as
   * the box sends it — cooldown, human check, 自领 — its card on top of 我的
   * 提交. The page gets the outcome to word itself; the box's text and
   * message stay as they were, and a lost answer is not kept to retry (the
   * page reads hb.mine()).
   */
  const submitForPage = useCallback(
    async (
      activityId: string,
      typed: string | null,
      origin: string,
      link: string | null,
    ): Promise<PageSubmitResult> => {
      const account = sessionUserOf(queryClient);
      if (!account) {
        if (!store.get(maintenanceAtom)) openAccount();
        return notJudged("login");
      }
      const activity = queryClient.getQueryData<PublicActivityDetail>(
        activityKeys.public(activityId, account.id),
      )?.activity;
      if (activity?.participationMode !== "code") return notJudged("not_code");
      const checked =
        typed === null
          ? { success: true as const, data: "" }
          : judgeAnswerSchema.safeParse(typed);
      if (!checked.success)
        return notJudged("invalid_input", {
          message: checked.error.issues[0]?.message ?? "请检查输入",
        });
      const waiting = () => {
        const left = attemptCooldownRemainingMs(account.id);
        return left > 0
          ? notJudged("cooldown", { seconds: Math.ceil(left / 1000) })
          : store.get(pendingAtom)
            ? notJudged("busy")
            : null;
      };
      const before = waiting();
      if (before) return before;
      const own = ownOf(activityId, account.id);
      if (
        !(await askPagePermission(store, {
          userId: account.id,
          activityId,
          origin,
          code: true,
          want: "submit",
        })) ||
        (own && !(await askSelfClaim(store, activityId, own)))
      )
        return notJudged("denied");
      // Asked meanwhile: the box may have sent one, or the account changed.
      if (sessionUserOf(queryClient)?.id !== account.id)
        return notJudged("login");
      const after = waiting();
      if (after) return after;
      // 链接参数 (docs/liebian-design.md §1): hb.submit() takes none of its
      // own; the one the page was told goes along (`link`).
      const input: ClaimActivityInput = {
        participationMode: "code",
        submissionId: crypto.randomUUID(),
        input: checked.data,
        ...(typed === null ? { join: true as const } : {}),
        ...(link ? { link } : {}),
      };
      const href = router.history.location.href;
      const stale = () =>
        router.history.location.href !== href ||
        sessionUserOf(queryClient)?.id !== account.id;
      store.set(pendingAtom, true);
      store.set(rewardAnimationAtom, {
        activityId,
        token: input.submissionId,
      });
      const setJudging = () =>
        store.set(judgingAtom, {
          activityId,
          id: input.submissionId,
          input: checked.data,
          at: Date.now(),
        });
      setJudging();
      let judged = false;
      try {
        const result = await claimWithChecks(
          activityId,
          input,
          stale,
          (asked) => (asked ? dropJudging(input.submissionId) : setJudging()),
        );
        if (typeof result === "string") return notJudged(result);
        if (
          result.result === "claimed" ||
          (result.result === "judged" && result.settled?.claim)
        )
          store.set(rewardAnimationAtom, {
            activityId,
            token: input.submissionId,
            landed: true,
          });
        // The page has its answer now; 我的提交 is read behind it.
        judged =
          result.result === "claimed" ||
          result.result === "rejected" ||
          result.result === "judged";
        if (judged)
          showAnswer(account.id, activityId, input.submissionId, result);
        switch (result.result) {
          case "claimed": {
            const balance = result.claim.activity.funding === "balance";
            if (balance)
              void queryClient.invalidateQueries({
                queryKey: sessionQueryKey,
              });
            const reply = result.claim.judge?.message;
            const money = sdkUnitOf(result.claim.activity);
            return {
              judged: true,
              claimed: true,
              amount: money.amount(result.claim.amount),
              unit: money.unit,
              ...(reply ? { reply } : {}),
            };
          }
          case "rejected":
            return {
              judged: true,
              claimed: false,
              ...(result.message ? { reply: result.message } : {}),
            };
          // Protocol 5: claimed when it settled them with money; what it
          // moved either way (multi-prize §4.4).
          case "judged": {
            const claim = result.settled?.claim;
            const balance = claim?.activity.funding === "balance";
            if (balance)
              void queryClient.invalidateQueries({
                queryKey: sessionQueryKey,
              });
            // 三方积分 (third-party-points §10): amounts in its decimals.
            const money = sdkUnitOf(claim?.activity ?? activity ?? {});
            const said = {
              ...(result.message ? { reply: result.message } : {}),
              added: money.amount(result.moved.added),
              pending: money.amount(
                result.settled ? "0.00" : result.moved.pending,
              ),
              settled: Boolean(result.settled),
            };
            return claim
              ? {
                  judged: true,
                  claimed: true,
                  amount: money.amount(claim.amount),
                  unit: money.unit,
                  ...said,
                }
              : { judged: true, claimed: false, ...said };
          }
          case "already_claimed":
            return notJudged("already_claimed");
          case "draft":
            return notJudged("not_open");
          default:
            return notJudged("ended");
        }
      } catch (error) {
        if (!(error instanceof ActivityRequestError))
          return notJudged("unconfirmed");
        switch (error.code) {
          case "JUDGE_FAILED":
            return notJudged("judge_failed");
          case "CODE_PAUSED":
            void queryClient.invalidateQueries({
              queryKey: activityKeys.public(activityId, account.id),
            });
            return notJudged("paused");
          // 商户余额不足 (docs/payout-stop-design.md §6): paused too, with
          // the server's words, which say why (sweep 2026-11-21, F5).
          case "MERCHANT_FUNDS_PAUSED":
            void queryClient.invalidateQueries({
              queryKey: activityKeys.public(activityId, account.id),
            });
            return notJudged("paused", { message: error.message });
          case "JUDGE_UNAVAILABLE":
          case "CODE_BUSY":
            return notJudged("try_later");
          // 到点执行 is running (docs/judge-wake-design.md §2.2): the
          // server's words say so.
          case "JUDGE_WAKING":
            return notJudged("try_later", { message: error.message });
          // Submitted in another 红包 or tab a moment ago: the server knows
          // the seconds, this page did not (2026-12-22).
          case "CLAIM_RATE_LIMITED":
            return notJudged("cooldown", {
              seconds: error.retryAfterSeconds ?? 1,
            });
          case "NOT_IN_SCOPE":
            noteOutOfScope(store, activityId);
            return notJudged("not_in_scope");
          case "CLAIM_BLOCKED":
            noteBlocked(store, activityId);
            void queryClient.invalidateQueries({
              queryKey: participationKey(account.id, activityId),
              exact: true,
            });
            return notJudged("not_in_scope", { message: error.message });
          case "HUMAN_CHECK_REQUIRED":
            return notJudged("human_check");
          // Protocol 5: settled already, with or without money.
          case "CODE_SETTLED":
            return notJudged("already_claimed");
          // 参加: not yet, already, or the code (or 5000 people) said no.
          case "NOT_JOINED":
            noteJoined(account.id, activityId, error);
            return notJudged("not_joined");
          case "ALREADY_JOINED":
            noteJoined(account.id, activityId, error);
            return notJudged("already_joined");
          case "JOIN_REFUSED":
          case "JOIN_FULL":
            return notJudged("refused", { message: error.message });
        }
        if (error.status === 429) return notJudged("try_later");
        if (error.status === 401) return notJudged("login");
        if (!refused(error)) return notJudged("unconfirmed");
        return notJudged("error", { message: error.message });
      } finally {
        store.set(pendingAtom, false);
        if (!judged) dropJudging(input.submissionId);
      }
    },
    [
      claimWithChecks,
      dropJudging,
      noteJoined,
      openAccount,
      ownOf,
      queryClient,
      router,
      showAnswer,
      store,
    ],
  );

  /**
   * 只填不交 (docs/judge-page-design.md §11.11): `hb.fill()` from any
   * 红包's 附带网页 puts its text in the box as the seal opens it, the
   * viewer sending it themselves. Nothing is asked of the server: what the
   * 红包 page can tell says why not, the rest waits for the send.
   */
  const fillForPage = useCallback(
    (activityId: string, text: string): PageFillResult => {
      if ([...text].length > 200)
        return notFilled("invalid_input", "最多 200 个字");
      if (/[\r\n]/.test(text)) return notFilled("invalid_input", "不能有换行");
      const account = sessionUserOf(queryClient);
      const activity = queryClient.getQueryData<PublicActivityDetail>(
        activityKeys.public(activityId, account?.id ?? null),
      )?.activity;
      // Nothing is typed here, or (meta.pageOnly) only in the page itself.
      if (
        activity?.participationMode === "direct" ||
        (activity?.judge?.pageOnly && activity.page)
      )
        return notFilled("no_input");
      if (!account) {
        if (!store.get(maintenanceAtom)) openAccount();
        return notFilled("login");
      }
      if (!activity) return notFilled("away");
      const participation = queryClient.getQueryData<ParticipationCache>(
        participationKey(account.id, activityId),
      );
      const code = activity.participationMode === "code";
      const entry = code
        ? judgeEntry(
            activity.judge,
            Boolean(activity.page),
            participation?.standing != null,
          )
        : "type";
      if (entry === "done") return notFilled("no_input");
      const standing = pageStanding(activity, account, participation);
      if (standing) return notFilled(standing);
      if (entry === "join") return notFilled("not_joined");
      if (store.get(pendingAtom)) return notFilled("busy");
      expand({ id: activityId, purpose: code ? "code" : "claim" }, text);
      return { filled: true };
    },
    [expand, openAccount, queryClient, store],
  );

  /**
   * 认人 (docs/page-identity-design.md): `hb.identity()` from any 红包's
   * 附带网页 — a token the site signs for the page's own server, once the
   * viewer allowed the page (with submitting, on a 代码判定红包). It never
   * opens the login card: the page asks for that on a click (hb.login()).
   */
  const identityForPage = useCallback(
    async (
      activityId: string,
      origin: string,
      nonce: string | undefined,
    ): Promise<PageIdentityResult> => {
      const account = sessionUserOf(queryClient);
      if (!account) return notIdentified("login");
      const activity = queryClient.getQueryData<PublicActivityDetail>(
        activityKeys.public(activityId, account.id),
      )?.activity;
      if (!activity) return notIdentified("away");
      if (!activity.page) return notIdentified("unavailable");
      if (
        !(await askPagePermission(store, {
          userId: account.id,
          activityId,
          origin,
          code: activity.participationMode === "code",
          want: "identity",
        }))
      )
        return notIdentified("denied");
      // Asked meanwhile: the account may have changed.
      if (sessionUserOf(queryClient)?.id !== account.id)
        return notIdentified("login");
      try {
        const identity = await readResponse<PageIdentity>(
          await fetch(
            `/api/activities/${encodeURIComponent(activityId)}/page-identity`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-CSRF-Token":
                  queryClient.getQueryData<SessionResponse>(sessionQueryKey)
                    ?.csrfToken ?? "",
              },
              body: JSON.stringify(nonce === undefined ? {} : { nonce }),
            },
          ),
        );
        return { identified: true, ...identity };
      } catch (error) {
        if (!(error instanceof ActivityRequestError))
          return notIdentified("error", "没有连上红包站，请稍后再试");
        if (error.status === 401) return notIdentified("login");
        if (
          error.code === "PAGE_NOT_FOUND" ||
          error.code === "IDENTITY_UNAVAILABLE"
        )
          return notIdentified("unavailable", error.message);
        return notIdentified("error", error.message);
      }
    },
    [queryClient, store],
  );

  /**
   * 验证其他口令: for someone who already took part. A correct 口令 is only
   * revealed to them (已解出); it never claims again. Shares the cooldown
   * with claiming, except for answers that need no check (06 §4).
   */
  const verifyIn = useCallback(
    async (activityId: string, password: string) => {
      if (store.get(pendingAtom)) return;
      if (!inspectPassword(password).valid) return;
      if (!guard()) return;
      const account = sessionUserOf(queryClient);
      if (!account) return;
      const known = queryClient.getQueryData<ActivityPasswords>(
        passwordKey(account.id, activityId),
      );
      const same = known?.passwords.find((item) => item.text === password);
      if (same) {
        store.set(messageAtom, {
          activityId,
          tone: "neutral",
          text: same.isRegistrationPassword
            ? "你已经用这个口令报过名了。"
            : same.isClaimPassword
              ? "你已经用这个口令领过了。"
              : "这个口令你已经解出了。",
        });
        return;
      }
      if (attemptCooldownRemainingMs(account.id) > 0) return;
      const href = router.history.location.href;
      store.set(pendingAtom, true);
      store.set(messageAtom, null);
      const say = (message: OmniMessage) => {
        hapticForTone(message.tone);
        store.set(messageAtom, { activityId, ...message });
      };
      try {
        const result = await solve.mutateAsync({
          id: activityId,
          input: { submissionId: crypto.randomUUID(), password },
        });
        if (
          router.history.location.href !== href ||
          sessionUserOf(queryClient)?.id !== account.id
        )
          return;
        if (result.outcome === "solved") {
          store.set(verifyNoticeAtom, {
            activityId,
            password,
            token: Date.now(),
          });
          if (router.history.location.state.omnibox) collapse();
          return;
        }
        if (result.outcome === "incorrect") {
          say({ tone: "danger", text: "口令不正确，请重新尝试。" });
          store.set(mismatchAtom, (count) => count + 1);
          return;
        }
        say({ tone: "neutral", text: "红包已结束，口令已公开。" });
      } catch (error) {
        if (error instanceof ActivityRequestError && error.status === 429)
          say({ tone: "warning", text: "尝试过于频繁，请稍后再试。" });
        else if (refused(error)) say({ tone: "warning", text: error.message });
        // Verifying changes nothing: a lost answer is simply tried again.
        else say({ tone: "warning", text: "没有收到验证结果，请再试一次。" });
      } finally {
        store.set(pendingAtom, false);
      }
    },
    [collapse, guard, queryClient, router, solve, store],
  );

  const runMessageAction = useCallback(
    (action: "login" | "global" | "square" | undefined) => {
      if (action === "login") {
        openAccount();
        return;
      }
      if (action === "square") {
        store.set(messageAtom, null);
        void leaveTo({ to: "/square" });
        return;
      }
      const expanded = Boolean(router.history.location.state.omnibox);
      const draftAtom = expanded ? editDraftAtom : startDraftAtom;
      if (action === "global") {
        rescope(null);
        store.set(messageAtom, null);
        void runDiscover(store.get(draftAtom), true);
      }
    },
    [leaveTo, openAccount, rescope, router, runDiscover, store],
  );

  const goHome = useCallback(() => {
    startedOver += 1;
    store.set(startDraftAtom, "");
    store.set(messageAtom, null);
    store.set(unconfirmedAtom, { ...store.get(unconfirmedAtom), lookup: null });
    const atStart = router.state.location.pathname === "/";
    if (atStart && !overlayOpen) {
      // On a phone, focus would open the search mode: wait for a tap.
      if (matchMedia("(pointer: fine)").matches && !phoneLikeNow())
        focusOmniboxInput();
      return;
    }
    void leaveTo({ to: "/" }, atStart || undefined);
  }, [leaveTo, overlayOpen, router, store]);

  return {
    leaveTo,
    expand,
    rescope,
    collapse,
    submit,
    runCommand,
    redeemIn,
    submitForPage,
    fillForPage,
    identityForPage,
    verifyIn,
    openAccount,
    goHome,
    runMessageAction,
    setMessage,
  };
}
