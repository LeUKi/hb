import { formatCount, formatWholeAmount } from "@hb/contracts";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useAtom } from "jotai";
import {
  AlertTriangle,
  ChevronRight,
  LogOut,
  PauseCircle,
  RotateCw,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useAccountProfile } from "../../lib/account-profile";
import { joinedCountOf, useHistorySummary } from "../../lib/activities";
import { getLoginHref } from "../../lib/auth";
import { authErrorOf } from "../../lib/auth-errors";
import { useBalancePages } from "../../lib/balance";
import { useHashTarget } from "../../lib/hash-target";
import { onLinkClick } from "../../lib/link-click";
import { currentMerchantOf, useMerchants } from "../../lib/merchants";
import {
  merchantPause,
  merchantPausedFor,
  quotaResumeWords,
} from "../../lib/payment-display";
import {
  usePersonalTokens,
  usePersonalTokenUsage,
} from "../../lib/personal-tokens";
import { useMyPointsKeys } from "../../lib/points";
import { useRankVisibility, useSetRankVisibility } from "../../lib/rank";
import { listCounts, useSentPages } from "../../lib/records";
import { openingLabel } from "../../lib/roster-time";
import {
  type SessionUser,
  useIdentity,
  useSessionUser,
} from "../../lib/session";
import { limitedOf, useShareQuotaRead } from "../../lib/share-quota";
import { authErrorAtom } from "../../lib/store";
import { useMyTips } from "../../lib/tips";
import { fullAmountText } from "../../lib/units";
import { PersonalTokensSection } from "../account/personal-tokens";
import { PointsKeysSection } from "../account/points-keys";
import {
  FigureBone,
  NoteBone,
  RetryButton,
  readState,
  SectionReadFailed,
  settled,
  useRereadFailed,
  useShownWith,
} from "../account/section-read";
import { TodoSection, todosOf } from "../account/todo";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import {
  Callout,
  Facts,
  InfoList,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import { Bone, PageLoad, readFailed } from "../page/page-state";
import { WeekShares } from "../quota/share-packs";
import { useSignOut } from "../shell/identity-check";
import { useWindowInfo } from "../shell/window-info";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { ButtonLink, MoreLink } from "../ui/button-link";
import { CopyButton } from "../ui/copy-button";
import { Switch } from "../ui/field";
import { Fish } from "../ui/fish";
import { MorphLabel } from "../ui/morph-label";
import { Reveal, Swap } from "../ui/reveal";
import { StatusChip } from "../ui/status-chip";
import { CredentialLine } from "./merchant-credential";
import { rankSwitchLabel, rankVisibilityNote } from "./rank-view";

/** Back from 刷新资料's round trip, the address carries this once. */
const refreshedFlag = "refreshed";

/**
 * 刷新资料: signs in again through LINUX DO, which reads the forum profile
 * anew. Back here the flag says it worked (then leaves the address); a
 * round trip that did not finish comes back with ?authError (the session
 * stays), which the shell turns into the note below the panel.
 */
function useProfileRefresh() {
  const router = useRouter();
  const [, setAuthError] = useAtom(authErrorAtom);
  const back = useLocation({
    select: (location) =>
      (location.search as Record<string, unknown>).profile === refreshedFlag,
  });
  const [state, setState] = useState<"idle" | "busy" | "done">(
    back ? "done" : "idle",
  );
  useEffect(() => {
    if (!back) return;
    setState("done");
    router.history.replace("/me", router.history.location.state);
  }, [back, router]);
  useEffect(() => {
    if (state !== "done") return;
    const timer = window.setTimeout(() => setState("idle"), 2400);
    return () => window.clearTimeout(timer);
  }, [state]);
  return {
    state,
    start: () => {
      if (state === "busy") return;
      setAuthError(null);
      setState("busy");
      window.location.assign(getLoginHref(`/me?profile=${refreshedFlag}`));
    },
  };
}

/**
 * /me 账号资料: who this account is on the site. The forum profile (昵称,
 * 用户名, 头像) comes from LINUX DO at each sign-in; the e-mail from Connect.
 */
export function MeView() {
  const user = useSessionUser();
  return user ? <Me user={user} /> : null;
}

function Me({ user }: { user: SessionUser }) {
  const { goHome, leaveTo } = useOmniboxController();
  // /help/token links to #me-personal-tokens.
  useHashTarget();
  // Everything the page shows is asked for as it opens, not once the page's
  // own two reads are in: the sections came a whole round trip later, and
  // pushed what one was looking at down (2026-12-26).
  const profile = useAccountProfile(user);
  const summary = useHistorySummary(user.id);
  // The first page of 我发的 carries the counts (草稿 among them). Read as
  // the page opens, never polled here: it was read every 15 s for that
  // one number (sweep 2026-11-21). It is 红包记录's own 全部 list, so
  // either page opens with what the other read.
  const sent = useSentPages(user.id, "all", false);
  const shareQuota = useShareQuotaRead(user.id);
  const tips = useMyTips(user.id);
  const merchants = useMerchants(user.id);
  const pointsKeys = useMyPointsKeys(user.id);
  const balance = useBalancePages(user.id, "all", Boolean(user.balance));
  const tokens = usePersonalTokens(user.id);
  // For its section, which reads it for itself too.
  usePersonalTokenUsage(user.id, Boolean(tokens.data?.items.length));
  const rereadFailed = useRereadFailed();
  const reread = () => void rereadFailed();
  const refresh = useProfileRefresh();
  const [authError] = useAtom(authErrorAtom);
  const signOut = useSignOut(goHome);
  const refreshError =
    authError && authError.owner === user.id
      ? authErrorOf(authError.code)
      : null;

  // Its own two reads; one that fails says so where it would show, and only
  // both failing is the site not answering.
  const own = [profile, summary];
  const down = own.every((read) => read.data === undefined && read.isError);
  const ready = useShownWith(
    own.every(settled),
    [
      sent,
      shareQuota,
      tips,
      merchants,
      pointsKeys,
      tokens,
      ...(user.balance ? [balance] : []),
    ].every(settled),
  );
  const shown = ready && !down;

  const merchant = currentMerchantOf(merchants.data);
  const todos = todosOf({
    merchant,
    sent: sent.data?.pages[0]?.items ?? [],
    keys: pointsKeys.data?.items ?? [],
  });
  // What there was as the page appeared. A later one is not put in over
  // what is being read (its own section says it); one put right leaves.
  const first = useRef<Set<string> | null>(null);
  if (shown && !first.current)
    first.current = new Set(todos.map((todo) => todo.key));
  const listed = todos.filter((todo) => first.current?.has(todo.key));
  const quota = limitedOf(shareQuota.data);

  return (
    <PageLoad
      frame
      load={{
        hasData: shown,
        isError:
          down ||
          (shown &&
            own.some((read) => read.data !== undefined && readFailed(read))),
        isFetching: own.some((read) => read.isFetching),
        refetch: async () => {
          reread();
          // Joins the reads just started, so none goes twice.
          const reads = await Promise.all(
            own.map((read) => read.refetch({ cancelRefetch: false })),
          );
          return reads.every((read) => !read.isError);
        },
      }}
    >
      <Page>
        <PageHeader
          title="账号资料"
          description="资料来自 LINUX DO，每次登录时同步。"
        />
        <WhoPanel user={user} refresh={refresh} />
        <Reveal show={Boolean(refreshError)}>
          <div role="alert">
            <Callout
              tone={refreshError?.tone === "neutral" ? "neutral" : "warning"}
              icon={AlertTriangle}
              title="刷新资料没有完成"
            >
              {refreshError?.refresh}资料保持原样，你仍是登录状态。
            </Callout>
          </div>
        </Reveal>

        <TodoSection items={listed} />

        <PageSection
          title="红包"
          id="me-records"
          action={
            <MoreLink
              href="/history"
              onGo={() => void leaveTo({ to: "/history" })}
            >
              红包记录
            </MoreLink>
          }
        >
          <Panel className="flex flex-col gap-4 p-5">
            <Totals summary={summary} sent={sent} onRetry={reread} />
            {/* Only while 份 are limited (docs/send-quota-design.md §5). */}
            <Reveal show={quota !== undefined}>
              {quota && <WeekShares quota={quota} />}
            </Reveal>
          </Panel>
        </PageSection>

        {user.balance && <MeBalance query={balance} onRetry={reread} />}

        <MeTips tips={tips} onRetry={reread} />

        <MeMerchant
          merchants={merchants}
          stopSaid={listed.some((todo) => todo.key === "funds")}
          onRetry={reread}
        />

        <MeRank user={user} onRetry={reread} />

        <PersonalTokensSection user={user} onRetry={reread} />

        {/* Only for those who have pasted a key. */}
        <PointsKeysSection user={user} />

        <PageSection title="资料" id="me-profile">
          <ProfileRows user={user} profile={profile} onRetry={reread} />
        </PageSection>

        <div className="grid justify-items-start gap-2 px-1">
          {signOut.error && (
            <p role="alert" className="text-sm text-danger">
              {signOut.error}
            </p>
          )}
          <Button
            variant="danger"
            size="sm"
            aria-disabled={signOut.busy || undefined}
            onClick={signOut.run}
          >
            <LogOut aria-hidden="true" />
            {signOut.busy ? "正在退出…" : "退出登录"}
          </Button>
        </div>
      </Page>
    </PageLoad>
  );
}

/**
 * Who this is, and 刷新资料, which reads just that anew. On a phone the
 * button is its icon, as 刷新 is, and what it is doing is said in @用户名's
 * place: neither takes a line of its own.
 */
function WhoPanel({
  user,
  refresh,
}: {
  user: SessionUser;
  refresh: ReturnType<typeof useProfileRefresh>;
}) {
  const { compact } = useWindowInfo();
  const busy = refresh.state === "busy";
  const said = busy
    ? "正在读取社区资料…"
    : refresh.state === "done"
      ? "资料已是最新"
      : "";
  // In full, on two lines if it must: nowhere else on the page has it.
  const username = (
    <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
      @{user.username}
    </p>
  );
  return (
    <Panel className="flex items-center gap-4 p-5">
      <Avatar name={user.displayName} src={user.avatarUrl} size={60} />
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="line-clamp-2 min-w-0 text-lg leading-6 font-semibold text-ink [overflow-wrap:anywhere]">
            {user.displayName}
          </span>
          {user.isAdmin && <StatusChip tone="gold">站长</StatusChip>}
        </p>
        {compact ? (
          <Swap id={refresh.state}>
            {said ? (
              // Said by the status beside the button.
              <p aria-hidden="true" className="text-sm text-ink-3">
                {said}
              </p>
            ) : (
              username
            )}
          </Swap>
        ) : (
          username
        )}
      </div>
      <div className="flex shrink-0 items-center">
        {compact ? (
          <span role="status" className="sr-only">
            {said}
          </span>
        ) : (
          <span
            role="status"
            className={said ? "mr-2 text-sm text-ink-3" : "text-sm text-ink-3"}
          >
            <MorphLabel>{said}</MorphLabel>
          </span>
        )}
        <Button
          size={compact ? "icon-sm" : "sm"}
          onClick={refresh.start}
          aria-disabled={busy || undefined}
          aria-label={compact ? "刷新资料" : undefined}
          title="重新登录一次，读取社区里最新的昵称和头像"
        >
          <RotateCw
            className={busy ? "motion-safe:animate-spin" : ""}
            aria-hidden="true"
          />
          {!compact && "刷新资料"}
        </Button>
      </div>
    </Panel>
  );
}

/** “草稿 2 个 ›”, in a figure's note: the way to what it counts. */
function NoteLink({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <a
      href={href}
      onClick={(event) =>
        onLinkClick(event, () => void router.navigate({ href }))
      }
      // Breaks only where a <wbr> says, and never before the arrow.
      // Taller to press than it looks.
      className="py-1.5 whitespace-nowrap text-accent-ink hover:underline"
    >
      {children}
      <ChevronRight
        className="inline size-3 align-[-0.125em]"
        aria-hidden="true"
      />
    </a>
  );
}

/** “，本月 46.00 LDC” after what a sum is of; nothing in a month without. */
const monthPart = (amount: string | undefined) =>
  Number(amount) > 0 && (
    <>
      ，
      <span className="whitespace-nowrap">
        本月 {fullAmountText(amount ?? "")}
      </span>
    </>
  );

/** 红包's four figures, two by two on a phone: what went out, what came in. */
function Totals({
  summary,
  sent,
  onRetry,
}: {
  summary: ReturnType<typeof useHistorySummary>;
  sent: ReturnType<typeof useSentPages>;
  onRetry: () => void;
}) {
  const totals = summary.data;
  const drafts = listCounts(sent.data?.pages[0]?.statusCounts).draft;
  const state = readState(summary);
  // Not 草稿 0 个 before the count is read, nor after a failed read: a
  // sheen bar, then the count (sweep 2026-11-21).
  const draftsNote = (
    <Swap id={sent.data ? "count" : sent.isError ? "none" : "loading"}>
      {sent.data ? (
        drafts > 0 ? (
          <NoteLink href="/history?filter=draft">
            草稿 {formatCount(drafts)} 个
          </NoteLink>
        ) : (
          `草稿 ${formatCount(drafts)} 个`
        )
      ) : sent.isError ? null : (
        <NoteBone />
      )}
    </Swap>
  );
  return (
    <Swap id={state === "again" ? "loading" : state}>
      {state === "failed" ? (
        <SectionReadFailed what="红包合计" onRetry={onRetry} />
      ) : (
        <Facts
          items={[
            {
              label: "发出的红包",
              value: totals ? (
                `${formatCount(totals.initiatedCount)} 个`
              ) : (
                <FigureBone said />
              ),
              note: draftsNote,
            },
            {
              label: "发出的金额",
              value: totals ? (
                fullAmountText(totals.sentAmount)
              ) : (
                <FigureBone />
              ),
              note: totals ? (
                <>大家领到的合计{monthPart(totals.sentThisMonth)}</>
              ) : (
                <NoteBone />
              ),
            },
            {
              label: "参与的红包",
              value: totals ? (
                `${formatCount(joinedCountOf(totals))} 个`
              ) : (
                <FigureBone />
              ),
            },
            {
              label: "领到",
              value: totals ? (
                fullAmountText(totals.receivedAmount)
              ) : (
                <FigureBone />
              ),
              // What is still on its way comes first: without it the sum
              // does not add up to what the Credit account got.
              note: !totals ? (
                <NoteBone />
              ) : Number(totals.pendingAmount) > 0 ? (
                <NoteLink href="/history?tab=joined&filter=waiting">
                  其中 {fullAmountText(totals.pendingAmount ?? "0")} <wbr />
                  还没到账
                </NoteLink>
              ) : (
                <>领取和中奖的合计{monthPart(totals.receivedThisMonth)}</>
              ),
            },
          ]}
        />
      )}
    </Swap>
  );
}

/** What is copied from here: the ids, and the e-mail 私信 go to. */
function ProfileRows({
  user,
  profile,
  onRetry,
}: {
  user: SessionUser;
  profile: ReturnType<typeof useAccountProfile>;
  onRetry: () => void;
}) {
  const { leaveTo } = useOmniboxController();
  const state = readState(profile);
  const email = profile.data?.user?.email ?? null;
  const linuxDoId = profile.data?.user?.linuxDoId ?? null;
  // Only these two are read: the rest is known from the sign-in.
  const unread =
    state === "failed" ? (
      <span className="text-ink-3">读取失败</span>
    ) : (
      <Bone className="h-4 w-32" radius={5} />
    );
  const retry =
    state === "failed" ? <RetryButton onRetry={onRetry} /> : undefined;
  return (
    <InfoList
      items={[
        // What others and sites 转账 to (balance-design §16).
        ...(linuxDoId || !profile.data
          ? [
              {
                label: "LINUX DO 数字 ID",
                value: linuxDoId ? (
                  <span className="font-mono text-sm">{linuxDoId}</span>
                ) : (
                  unread
                ),
                action: linuxDoId ? (
                  <CopyButton value={linuxDoId} label="LINUX DO 数字 ID" />
                ) : (
                  retry
                ),
              },
            ]
          : []),
        {
          label: "本账号 ID",
          value: <span className="font-mono text-sm">{user.id}</span>,
          action: <CopyButton value={user.id} label="本账号 ID" />,
        },
        {
          label: "隐私邮箱",
          value: profile.data ? (email ?? "未提供") : unread,
          action: email ? <CopyButton value={email} label="隐私邮箱" /> : retry,
          // 私信通知 (docs/notification-design.md §4) go to it.
          note: (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                由 LINUX DO Connect 提供，发到这里的信会变成你的社区私信。
              </span>
              <MoreLink
                href="/notifications"
                onGo={() => void leaveTo({ to: "/notifications" })}
              >
                私信通知设置
              </MoreLink>
            </span>
          ),
        },
      ]}
    />
  );
}

/**
 * LDC 商户 (07 §4), for accounts with one: whether it can pay now. A
 * failed credential or a pause holds payments, unseen from here before.
 * `stopSaid`: 需要处理 says until when a short balance may last.
 */
function MeMerchant({
  merchants,
  stopSaid,
  onRetry,
}: {
  merchants: ReturnType<typeof useMerchants>;
  stopSaid: boolean;
  onRetry: () => void;
}) {
  const { leaveTo } = useOmniboxController();
  const merchant = currentMerchantOf(merchants.data);
  const state = readState(merchants);
  const stopAt = merchant?.fundsStopAt;
  const pausedFor = merchant && merchantPausedFor(merchant);
  const next =
    pausedFor === "quota"
      ? `，${quotaResumeWords(merchant?.quotaResumeAt)}自动继续`
      : stopAt && !stopSaid
        ? `，将自动重试至 ${openingLabel(Date.parse(stopAt))}`
        : "";
  return (
    // Most accounts have none, and one read for the first time says nothing;
    // a failed read does, or a merchant would seem to be gone.
    <Reveal show={merchant !== null || state === "failed" || state === "again"}>
      <PageSection
        title="LDC 商户"
        id="me-merchant"
        action={
          <MoreLink
            href="/merchant"
            onGo={() => void leaveTo({ to: "/merchant" })}
          >
            商户
          </MoreLink>
        }
      >
        <Panel className="p-5">
          <Swap id={state}>
            {merchant ? (
              <div className="grid gap-2">
                <p className="truncate font-semibold text-ink">
                  {merchant.label}
                </p>
                <CredentialLine
                  merchant={merchant}
                  rejectedNote="需要重新填写密钥"
                />
                {pausedFor && (
                  <p className="flex items-start gap-1.5 text-sm text-warning tabular-nums">
                    <PauseCircle
                      className="mt-[3px] size-4 shrink-0"
                      aria-hidden="true"
                    />
                    {merchantPause(pausedFor).title}
                    {next}
                  </p>
                )}
              </div>
            ) : state === "failed" ? (
              <SectionReadFailed what="LDC 商户" onRetry={onRetry} />
            ) : (
              <FigureBone said />
            )}
          </Swap>
        </Panel>
      </PageSection>
    </Reveal>
  );
}

/**
 * 打赏 (docs/tip-design.md): one's cards in use and the last 7 days' tips,
 * the way to 我的打赏, and its warning when tips cannot come in at Credit
 * 站. With no card: how to make one. Away while 打赏 is off and none made:
 * most have it, so its place is kept while it is read.
 */
function MeTips({
  tips,
  onRetry,
}: {
  tips: ReturnType<typeof useMyTips>;
  onRetry: () => void;
}) {
  const { leaveTo } = useOmniboxController();
  const navigate = useNavigate();
  const { data } = tips;
  const state = readState(tips);
  const active = data?.cards.filter((card) => card.active) ?? [];
  // A card stopped since brought its week's in too, as 我的打赏 counts it.
  const week = (data?.cards ?? []).reduce(
    (sum, card) => ({
      count: sum.count + card.week.count,
      amountMinor: sum.amountMinor + card.week.amountMinor,
    }),
    { count: 0, amountMinor: 0 },
  );
  return (
    <Reveal show={!data || data.enabled || data.cards.length > 0}>
      <PageSection
        title="打赏"
        id="me-tips"
        action={
          <MoreLink href="/tips" onGo={() => void leaveTo({ to: "/tips" })}>
            我的打赏
          </MoreLink>
        }
      >
        <Panel className="p-5">
          <Swap id={state === "again" ? "loading" : state}>
            {data ? (
              <div className="grid gap-3">
                {data.cards.length === 0 ? (
                  <div className="grid gap-2 text-sm text-ink-2">
                    <p>
                      还没有打赏卡。建一张，贴到社区的帖子末尾或个人页的“关于我”里，别人点一下就能打赏你。
                    </p>
                    <ButtonLink
                      href="/tips/new"
                      onGo={() => void navigate({ to: "/tips/new" })}
                      variant="secondary"
                      size="xs"
                      className="justify-self-start"
                    >
                      新建打赏卡
                    </ButtonLink>
                  </div>
                ) : (
                  <Facts
                    items={[
                      { label: "打赏卡", value: `${active.length} 张在用` },
                      {
                        label: "近 7 天收到",
                        value: `${formatWholeAmount(week.amountMinor)} LDC`,
                        note: `${formatCount(week.count)} 次`,
                      },
                    ]}
                  />
                )}
                {/* Not before the first card: to someone new it read as if
                    something were wrong with the account. Making one says it. */}
                {data.cards.length > 0 &&
                  !data.receiving.available &&
                  data.receiving.reason !== "offline" && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-warning">
                      <span>
                        {data.receiving.reason === "unverified"
                          ? "LDC 商户的凭证还没通过检查"
                          : "还没有配置 LDC 商户"}
                        ：现在只有开通🐟额 PLUS 的人能打赏你。
                      </span>
                      <MoreLink
                        href="/merchant"
                        onGo={() => void leaveTo({ to: "/merchant" })}
                        className="-my-1 -ml-2"
                      >
                        {data.receiving.reason === "unverified"
                          ? "去更新"
                          : "去配置"}
                      </MoreLink>
                    </div>
                  )}
              </div>
            ) : state === "failed" ? (
              <SectionReadFailed what="打赏" onRetry={onRetry} />
            ) : (
              <Facts
                items={[
                  { label: "打赏卡", value: <FigureBone said /> },
                  {
                    label: "近 7 天收到",
                    value: <FigureBone />,
                    note: <NoteBone />,
                  },
                ]}
              />
            )}
          </Swap>
        </Panel>
      </PageSection>
    </Reveal>
  );
}

/** 🐟额, for accounts let in: what is kept, and the way to its page. */
function MeBalance({
  query,
  onRetry,
}: {
  query: ReturnType<typeof useBalancePages>;
  onRetry: () => void;
}) {
  const { leaveTo } = useOmniboxController();
  const account = query.data?.pages[0]?.account;
  // Never a 0 that is not one: a sheen bar until the figures are in, and a
  // failed read says so, with 重试 (sweep 2026-11-21). A retry shows the
  // bar again.
  const state = account
    ? "account"
    : readFailed(query) && !query.isFetching
      ? "failed"
      : "loading";
  return (
    <PageSection
      title="🐟额"
      id="me-balance"
      action={
        <MoreLink href="/balance" onGo={() => void leaveTo({ to: "/balance" })}>
          明细
        </MoreLink>
      }
    >
      <Panel className="p-5">
        <Swap id={state}>
          {account ? (
            <Facts
              items={[
                {
                  label: "可用",
                  value: <Fish minor={account.availableMinor} />,
                },
                // As on 🐟额: these only when there is some.
                ...(account.withdrawingMinor > 0
                  ? [
                      {
                        label: "转出中",
                        value: <Fish minor={account.withdrawingMinor} />,
                      },
                    ]
                  : []),
                ...(account.unclaimedMinor > 0
                  ? [
                      {
                        label: "发出未领",
                        value: <Fish minor={account.unclaimedMinor} />,
                      },
                    ]
                  : []),
              ]}
            />
          ) : state === "failed" ? (
            <SectionReadFailed what="🐟额" onRetry={onRetry} />
          ) : (
            <Facts items={[{ label: "可用", value: <FigureBone said /> }]} />
          )}
        </Swap>
      </Panel>
    </PageSection>
  );
}

const rankBoards = ["sent", "received"] as const;

/**
 * 排行榜 (07 §4, §15): the two switches, as on the board itself, and the
 * way to it. Everyone has them, so their place is kept while they are read.
 */
function MeRank({ user, onRetry }: { user: SessionUser; onRetry: () => void }) {
  const { leaveTo } = useOmniboxController();
  const { csrfToken } = useIdentity();
  const visibility = useRankVisibility(user.id);
  const save = useSetRankVisibility(user.id, csrfToken ?? "");
  const shown = visibility.data;
  const state = readState(visibility);
  return (
    <PageSection
      title="排行榜"
      id="me-rank"
      action={
        <MoreLink href="/rank" onGo={() => void leaveTo({ to: "/rank" })}>
          排行榜
        </MoreLink>
      }
    >
      <Panel className="p-5">
        <Swap id={state === "again" ? "loading" : state}>
          {state === "failed" ? (
            <SectionReadFailed what="排行榜设置" onRetry={onRetry} />
          ) : (
            <div className="grid gap-4">
              {rankBoards.map((board) =>
                shown ? (
                  <Switch
                    key={board}
                    checked={shown[board]}
                    onChange={(visible) => save.mutate({ board, visible })}
                    label={rankSwitchLabel[board]}
                    description={
                      <MorphLabel fit={false}>
                        {save.isError && save.variables?.board === board
                          ? "没有保存，请稍后再试。"
                          : rankVisibilityNote(shown[board])}
                      </MorphLabel>
                    }
                  />
                ) : (
                  // Its words are known; whether it is on is not.
                  <div
                    key={board}
                    className="flex items-start justify-between gap-4"
                  >
                    <div className="grid gap-0.5">
                      <span className="text-sm font-medium text-ink">
                        {rankSwitchLabel[board]}
                      </span>
                      <span
                        aria-hidden="true"
                        className="flex h-5 items-center"
                      >
                        <Bone className="h-3 w-44" />
                      </span>
                    </div>
                    <span aria-hidden="true" className="mt-0.5">
                      <Bone className="h-6 w-10" radius={12} />
                    </span>
                  </div>
                ),
              )}
            </div>
          )}
        </Swap>
      </Panel>
    </PageSection>
  );
}
