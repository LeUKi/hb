import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useAtom } from "jotai";
import {
  AlertTriangle,
  ChevronRight,
  LogOut,
  PauseCircle,
  RotateCw,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useAccountProfile } from "../../lib/account-profile";
import { useHistorySummary } from "../../lib/activities";
import { getLoginHref } from "../../lib/auth";
import { authErrorOf } from "../../lib/auth-errors";
import { useBalancePages } from "../../lib/balance";
import { cn } from "../../lib/cn";
import { useHashTarget } from "../../lib/hash-target";
import { useCurrentMerchant } from "../../lib/merchants";
import { merchantPause } from "../../lib/payment-display";
import { useRankVisibility, useSetRankVisibility } from "../../lib/rank";
import { sentCounts, useSentPages } from "../../lib/records";
import {
  type SessionUser,
  useIdentity,
  useSessionUser,
} from "../../lib/session";
import { useShareQuota } from "../../lib/share-quota";
import { authErrorAtom } from "../../lib/store";
import { useMyTips } from "../../lib/tips";
import { PersonalTokensSection } from "../account/personal-tokens";
import { PointsKeysSection } from "../account/points-keys";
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
import { Bone, PageLoad, queriesLoad, readFailed } from "../page/page-state";
import { WeekShares } from "../quota/share-packs";
import { useSignOut } from "../shell/identity-check";
import { ldc } from "../tips/tip-card";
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
  if (!user) return null;
  return (
    <>
      {user.balance && <BalanceRead user={user} />}
      <Me user={user} />
    </>
  );
}

function Me({ user }: { user: SessionUser }) {
  const { goHome, leaveTo } = useOmniboxController();
  // /help/token links to #me-personal-tokens.
  useHashTarget();
  const profile = useAccountProfile(user);
  const summary = useHistorySummary(user.id);
  const shareQuota = useShareQuota(user.id);
  // The first page of 我发的 carries the counts (草稿 among them). Read as
  // the page opens, never polled here: it was read every 15 s for that
  // one number (sweep 2026-11-21). It is 红包记录's own 全部 list, so
  // either page opens with what the other read.
  const sent = useSentPages(user.id, "all", false);
  const refresh = useProfileRefresh();
  const [authError] = useAtom(authErrorAtom);
  const signOut = useSignOut(goHome);
  const refreshError =
    authError && authError.owner === user.id
      ? authErrorOf(authError.code)
      : null;
  const email = profile.data?.user?.email ?? null;
  const linuxDoId = profile.data?.user?.linuxDoId ?? null;
  const totals = summary.data;
  const drafts = sentCounts(sent.data?.pages[0]?.statusCounts).draft;

  return (
    <PageLoad load={queriesLoad(profile, summary)}>
      <Page>
        <PageHeader
          title="账号资料"
          description="资料来自 LINUX DO，每次登录时同步。"
        />
        <Panel className="flex flex-wrap items-center gap-x-4 gap-y-3 p-5">
          <Avatar name={user.displayName} src={user.avatarUrl} size={60} />
          {/* On phones 刷新资料 takes a line of its own, not the name's room. */}
          <div className="grid min-w-40 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5">
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="max-w-full truncate text-lg font-semibold text-ink">
                {user.displayName}
              </span>
              {user.isAdmin && <StatusChip tone="gold">管理员</StatusChip>}
            </p>
            <p className="truncate text-sm text-ink-2">@{user.username}</p>
          </div>
          <div className="flex items-center">
            <span
              role="status"
              className={cn(
                "text-sm text-ink-3",
                refresh.state !== "idle" && "mr-2",
              )}
            >
              <MorphLabel>
                {refresh.state === "busy"
                  ? "正在读取社区资料…"
                  : refresh.state === "done"
                    ? "资料已是最新"
                    : ""}
              </MorphLabel>
            </span>
            <Button
              size="sm"
              onClick={refresh.start}
              aria-disabled={refresh.state === "busy" || undefined}
              title="重新登录一次，读取社区里最新的昵称和头像"
            >
              <RotateCw
                className={
                  refresh.state === "busy" ? "motion-safe:animate-spin" : ""
                }
                aria-hidden="true"
              />
              刷新资料
            </Button>
          </div>
        </Panel>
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
            {/* Two by two on a phone: what went out, then what came in. */}
            <Facts
              items={[
                {
                  label: "发出的红包",
                  value: `${totals?.initiatedCount ?? 0} 个`,
                  // Not 草稿 0 个 before the count is read, nor after a
                  // failed read: a sheen bar, then the count (sweep
                  // 2026-11-21).
                  note: (
                    <Swap
                      id={
                        sent.data ? "count" : sent.isError ? "none" : "loading"
                      }
                    >
                      {sent.data ? (
                        drafts > 0 ? (
                          <DraftsLink count={drafts} />
                        ) : (
                          `草稿 ${drafts} 个`
                        )
                      ) : sent.isError ? null : (
                        <span
                          aria-hidden="true"
                          className="flex h-4 items-center"
                        >
                          <Bone className="h-3 w-14" />
                        </span>
                      )}
                    </Swap>
                  ),
                },
                {
                  label: "发出的金额",
                  value: `${totals?.sentAmount ?? "0.00"} LDC`,
                  note: "大家领到的合计",
                },
                {
                  label: "参与的红包",
                  value: `${totals?.participatedCount ?? 0} 个`,
                },
                {
                  label: "领到",
                  value: `${totals?.receivedAmount ?? "0.00"} LDC`,
                  note: "领取和中奖的合计",
                },
              ]}
            />
            {/* Only while 份 are limited (docs/send-quota-design.md §5). */}
            <Reveal show={shareQuota !== undefined}>
              {shareQuota && <WeekShares quota={shareQuota} />}
            </Reveal>
          </Panel>
        </PageSection>

        {user.balance && <MeBalance user={user} />}

        <MeTips user={user} />

        <MeMerchant user={user} />

        {/* Its own read: the page does not wait for it, and without it
            the section stays away. */}
        <MeRank user={user} />

        <PersonalTokensSection user={user} />

        {/* Its own read too: only for those who have pasted a key. */}
        <PointsKeysSection user={user} />

        <PageSection title="资料" id="me-profile">
          <InfoList
            items={[
              { label: "昵称", value: user.displayName },
              { label: "社区用户名", value: `@${user.username}` },
              // What others and sites 转账 to (balance-design §16).
              ...(linuxDoId
                ? [
                    {
                      label: "LINUX DO 数字 ID",
                      value: (
                        <span className="font-mono text-sm">{linuxDoId}</span>
                      ),
                      action: (
                        <CopyButton
                          value={linuxDoId}
                          label="LINUX DO 数字 ID"
                        />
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
                value: email ?? "未提供",
                action: email ? (
                  <CopyButton value={email} label="隐私邮箱" />
                ) : undefined,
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

const draftsHref = "/history?filter=draft";

/** 草稿 N 个, the way to them: 红包记录, 我发的, its 草稿 filter. */
function DraftsLink({ count }: { count: number }) {
  const router = useRouter();
  return (
    <a
      href={draftsHref}
      onClick={(event) => {
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          event.button !== 0
        )
          return;
        event.preventDefault();
        void router.navigate({ href: draftsHref });
      }}
      className="inline-flex items-center text-accent-ink hover:underline"
    >
      草稿 {count} 个
      <ChevronRight className="size-3" aria-hidden="true" />
    </a>
  );
}

/**
 * LDC 商户 (07 §4), for accounts with one: whether it can pay now. A
 * failed credential or a pause holds payments, unseen from here before.
 */
function MeMerchant({ user }: { user: SessionUser }) {
  const { leaveTo } = useOmniboxController();
  const { merchant } = useCurrentMerchant(user.id);
  // Short of funds is said whatever the engine's last word (payout-stop §4).
  const pausedFor = merchant?.fundsStopAt ? "funds" : merchant?.pausedReason;
  const pause = pausedFor
    ? merchantPause(pausedFor, {
        resumeAt: merchant?.quotaResumeAt,
        stopAt: merchant?.fundsStopAt,
      })
    : null;
  return (
    <Reveal show={Boolean(merchant)}>
      {merchant && (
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
          <Panel className="grid gap-2 p-5">
            <p className="truncate font-semibold text-ink">{merchant.label}</p>
            <CredentialLine merchant={merchant} />
            {pause && (
              <p className="flex items-center gap-1.5 text-sm text-warning">
                <PauseCircle className="size-4 shrink-0" aria-hidden="true" />
                {pause.title}
              </p>
            )}
          </Panel>
        </PageSection>
      )}
    </Reveal>
  );
}

/**
 * 打赏 (docs/tip-design.md): one's cards in use and the last 7 days' tips,
 * the way to 我的打赏, and its warning when tips cannot come in at Credit
 * 站. With no card: how to make one. Away while 打赏 is off and none made.
 */
function MeTips({ user }: { user: SessionUser }) {
  const { leaveTo } = useOmniboxController();
  const navigate = useNavigate();
  const query = useMyTips(user.id);
  const data = query.data;
  const active = data?.cards.filter((card) => card.active) ?? [];
  const week = active.reduce(
    (sum, card) => ({
      count: sum.count + card.week.count,
      amountMinor: sum.amountMinor + card.week.amountMinor,
    }),
    { count: 0, amountMinor: 0 },
  );
  const shown = Boolean(data && (data.enabled || data.cards.length > 0));
  return (
    <Reveal show={shown}>
      {data && (
        <PageSection
          title="打赏"
          id="me-tips"
          action={
            <MoreLink href="/tips" onGo={() => void leaveTo({ to: "/tips" })}>
              我的打赏
            </MoreLink>
          }
        >
          <Panel className="grid gap-3 p-5">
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
                    value: `${week.count} 次 · ${ldc(week.amountMinor)} LDC`,
                  },
                ]}
              />
            )}
            {!data.receiving.available &&
              data.receiving.reason !== "offline" && (
                <p className="text-sm text-warning">
                  {data.receiving.reason === "unverified"
                    ? "LDC 商户的密钥还没通过检查"
                    : "还没有配置 LDC 商户"}
                  ：现在只有开通🐟额 PLUS 的人能打赏你。
                </p>
              )}
          </Panel>
        </PageSection>
      )}
    </Reveal>
  );
}

/**
 * Starts the 🐟额 read as /me opens, beside the page's own reads: inside
 * the page it waited for them, a whole round trip (sweep 2026-11-21).
 */
function BalanceRead({ user }: { user: SessionUser }) {
  useBalancePages(user.id, "all");
  return null;
}

/** 🐟额, for accounts let in: what is kept, and the way to its page. */
function MeBalance({ user }: { user: SessionUser }) {
  const { leaveTo } = useOmniboxController();
  const query = useBalancePages(user.id, "all");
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
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
              <span role="alert">🐟额读取失败。</span>
              <Button
                size="xs"
                variant="quiet"
                className="-my-1"
                onClick={() => void query.refetch()}
              >
                <RotateCw aria-hidden="true" />
                重试
              </Button>
            </div>
          ) : (
            <Facts
              items={[
                {
                  label: "可用",
                  value: (
                    <span
                      role="status"
                      aria-label="正在读取"
                      className="flex h-7 items-center"
                    >
                      <Bone className="h-5 w-24" radius={6} />
                    </span>
                  ),
                },
              ]}
            />
          )}
        </Swap>
      </Panel>
    </PageSection>
  );
}

/**
 * 排行榜 (07 §4, §15): the two switches, as on the board itself, and the
 * way to it.
 */
function MeRank({ user }: { user: SessionUser }) {
  const { leaveTo } = useOmniboxController();
  const { csrfToken } = useIdentity();
  const visibility = useRankVisibility(user.id);
  const save = useSetRankVisibility(user.id, csrfToken ?? "");
  const shown = visibility.data;
  return (
    <Reveal show={Boolean(shown)}>
      {shown && (
        <PageSection
          title="排行榜"
          id="me-rank"
          action={
            <MoreLink href="/rank" onGo={() => void leaveTo({ to: "/rank" })}>
              排行榜
            </MoreLink>
          }
        >
          <Panel className="grid gap-4 p-5">
            {(["sent", "received"] as const).map((board) => (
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
            ))}
          </Panel>
        </PageSection>
      )}
    </Reveal>
  );
}
