import type { Merchant, MerchantChangePreview } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  KeyRound,
  PauseCircle,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { ActivityRequestError } from "../../lib/activities";
import { useReceivedCheckouts } from "../../lib/balance";
import { onLinkClick } from "../../lib/link-click";
import {
  MerchantChangeConfirmationError,
  useMerchant,
  useMerchants,
  useMerchantUsage,
  useMerchantWrites,
} from "../../lib/merchants";
import {
  credentialReason,
  merchantPause,
  merchantPausedFor,
} from "../../lib/payment-display";
import { clockLabel } from "../../lib/roster-time";
import { type SessionUser, useIdentity } from "../../lib/session";
import { useMyTips } from "../../lib/tips";
import { fullAmountText } from "../../lib/units";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import {
  Callout,
  Facts,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import { Bone, PageLoad, queryLoad } from "../page/page-state";
import { LeaveGuard } from "../shell/leave-guard";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { MoreLink } from "../ui/button-link";
import { CopyButton } from "../ui/copy-button";
import { Field, SecretInput, TextInput } from "../ui/field";
import { fishText } from "../ui/fish";
import { Reveal, RevealInline, Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { ChangeDialog, clientIdError, saveError } from "./merchant-change";
import { CredentialLine } from "./merchant-credential";
import { MerchantGuide } from "./merchant-guide";
import { CreditMerchantLink } from "./merchant-pause";
import { MessageView } from "./message-view";

const PAGE_NOTE = "用商户发的红包，由集市应用直接付给领取者，不经过本站。";

/** The merchant at a glance: which one, whether it can pay, what it pays. */
function MerchantSummary({
  merchant,
  user,
  focusNext,
}: {
  merchant: Merchant;
  user: SessionUser;
  focusNext?: { current: boolean };
}) {
  const usageQuery = useMerchantUsage(user.id, merchant.id);
  const usage = usageQuery.data;
  // Just configured: the form gave way to this panel; focus its name.
  const titleRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!focusNext?.current) return;
    focusNext.current = false;
    titleRef.current?.focus({ preventScroll: true });
  }, [focusNext]);
  const { leaveTo } = useOmniboxController();
  const current = merchant.usageStatus === "current";
  const verification = merchant.credentialVerification;
  const rejected = verification.status === "rejected";
  const pausedFor = merchantPausedFor(merchant);
  // Its 密钥 turned down is the red note's to say, once.
  const pause =
    pausedFor && !(pausedFor === "credentials" && rejected)
      ? merchantPause(pausedFor, {
          resumeAt: merchant.quotaResumeAt,
          queued: usage?.openPayments,
          stopAt: merchant.fundsStopAt,
          legacy: !current,
        })
      : null;
  return (
    <Panel className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-start gap-x-3.5 gap-y-3">
        <Squircle radius={14}>
          <span className="grid size-12 shrink-0 place-items-center bg-gold-soft text-gold-ink">
            <KeyRound className="size-[22px]" aria-hidden="true" />
          </span>
        </Squircle>
        <div className="grid min-w-0 flex-1 gap-1.5">
          <p className="flex min-w-0 items-center gap-2">
            <span
              ref={titleRef}
              tabIndex={-1}
              className="truncate text-lg font-semibold text-ink outline-none"
            >
              {merchant.label}
            </span>
            <StatusChip tone={current ? "gold" : "neutral"}>
              {current ? "当前商户" : "历史商户"}
            </StatusChip>
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-sm text-ink-2">
            <span className="shrink-0 text-ink-3">Client ID</span>
            <span className="truncate font-mono">{merchant.clientId}</span>
            <CopyButton value={merchant.clientId} label="Client ID" />
          </p>
          <CredentialLine merchant={merchant} />
        </div>
      </div>
      {/* They follow the merchant's state: they open and close in place. */}
      <Reveal show={rejected}>
        <Callout
          tone="danger"
          icon={AlertTriangle}
          title={credentialReason(verification.reason)}
          className="text-pretty"
        >
          {current
            ? "新红包暂时不能开放，已领取的奖励也暂停发放。"
            : "用它发的红包，奖励暂停发放。"}
          在下面填写现在的密钥，检查通过后自动继续。
        </Callout>
      </Reveal>
      {/* How many wait is part of it: it opens once that is read. */}
      <Reveal show={Boolean(pause) && !usageQuery.isPending}>
        <Callout
          tone="warning"
          icon={PauseCircle}
          title={pause?.title}
          className="text-pretty"
        >
          {pausedFor === "funds" ? (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span>{pause?.text}</span>
              <CreditMerchantLink />
            </span>
          ) : (
            pause?.text
          )}
        </Callout>
      </Reveal>
      <Reveal show={!current}>
        <Callout>
          历史商户不能用来开放新红包。
          {!rejected &&
            "已开放的红包继续用它付款；如果它的密钥变了，可以在这里更新。"}
        </Callout>
      </Reveal>
      <div className="border-line border-t pt-4">
        <Facts
          trailing={
            <MoreLink
              href="/payments"
              onGo={() => void leaveTo({ to: "/payments" })}
            >
              付款记录
            </MoreLink>
          }
          items={[
            {
              label: "用它付款的红包",
              value: usage ? `${formatCount(usage.activities)} 个` : "—",
              note: !usage
                ? undefined
                : usage.activities === 0
                  ? "还没有红包用它"
                  : usage.activeActivities > 0
                    ? `进行中 ${formatCount(usage.activeActivities)} 个`
                    : "都已结束",
            },
            {
              label: "未完成的付款",
              value: usage ? `${formatCount(usage.openPayments)} 笔` : "—",
              note: !usage
                ? undefined
                : usage.openPayments > 0
                  ? fullAmountText(usage.openAmount)
                  : usage.payments === 0
                    ? "还没有付款"
                    : usage.failedPayments > 0
                      ? `另有 ${formatCount(usage.failedPayments)} 笔发放失败`
                      : "全部已发放",
            },
            {
              label: "已发放",
              value: usage ? fullAmountText(usage.confirmedAmount) : "—",
            },
          ]}
        />
      </div>
    </Panel>
  );
}

/**
 * Name, Client ID and 密钥. The 密钥 is never shown back: empty keeps the
 * one saved. A new Client ID needs its own 密钥. Saving starts a check.
 */
function MerchantForm({
  merchant,
  user,
  csrfToken,
}: {
  merchant: Merchant;
  user: SessionUser;
  csrfToken: string;
}) {
  const writes = useMerchantWrites(user.id, csrfToken, merchant.id);
  const [label, setLabel] = useState(merchant.label);
  const [clientId, setClientId] = useState(merchant.clientId);
  const [secret, setSecret] = useState("");
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<MerchantChangePreview | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = { label: useId(), client: useId(), secret: useId() };
  const busy = writes.update.isPending || writes.changeImpact.isPending;

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2400);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const clientChanged = clientId.trim() !== merchant.clientId;
  const credentialsChanged = clientChanged || secret.length > 0;
  const changed = label.trim() !== merchant.label || credentialsChanged;
  const missingSecret = clientChanged && !secret;
  const idError = clientIdError(clientId);
  const valid =
    changed && label.trim() && clientId.trim() && !idError && !missingSecret;

  const commit = (confirmationToken?: string) => {
    setError(null);
    writes.update.mutate(
      {
        requestId: crypto.randomUUID(),
        version: merchant.version,
        label: label.trim(),
        ...(clientChanged ? { clientId: clientId.trim() } : {}),
        ...(secret ? { secret } : {}),
        ...(confirmationToken ? { confirmationToken } : {}),
      },
      {
        onSuccess: ({ merchant: next }) => {
          setPreview(null);
          setNote(null);
          setLabel(next.label);
          setClientId(next.clientId);
          setSecret("");
          setSaved(true);
        },
        onError: (failure) => {
          // The impact moved meanwhile: show the new counts, ask again.
          if (failure instanceof MerchantChangeConfirmationError) {
            setPreview(failure.change);
            setNote(failure.message);
            return;
          }
          setPreview(null);
          setError(saveError(failure, "配置没有改"));
        },
      },
    );
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setError(null);
    if (!credentialsChanged) {
      commit();
      return;
    }
    writes.changeImpact.mutate(undefined, {
      onSuccess: (impact) => {
        if (Object.values(impact.impact).some((count) => count > 0)) {
          setNote(null);
          setPreview(impact);
        } else commit(impact.confirmationToken);
      },
      onError: (failure) => setError(saveError(failure, "配置没有改")),
    });
  };
  // 撤销修改 goes away with the changes: focus moves to 保存配置.
  const saveRef = useRef<HTMLButtonElement>(null);
  const undo = () => {
    setLabel(merchant.label);
    setClientId(merchant.clientId);
    setSecret("");
    saveRef.current?.focus();
  };

  return (
    <Panel>
      <LeaveGuard
        when={changed && !busy}
        message="商户配置改过的内容还没保存，离开后会丢失。"
      />
      <form className="flex flex-col gap-4 p-5" onSubmit={submit} noValidate>
        <Field
          label="商户名称"
          htmlFor={ids.label}
          error={label.trim() ? null : "请填写商户名称"}
          live
        >
          <TextInput
            id={ids.label}
            value={label}
            maxLength={100}
            onChange={(event) => setLabel(event.target.value)}
            invalid={!label.trim()}
          />
        </Field>
        <Field
          label="Client ID"
          htmlFor={ids.client}
          hint="在 Credit 站的集市应用里查看。改 Client ID 时要同时填写它的密钥。"
          error={idError}
          live
        >
          <TextInput
            id={ids.client}
            value={clientId}
            mono
            autoComplete="off"
            spellCheck={false}
            invalid={Boolean(idError)}
            onChange={(event) => setClientId(event.target.value)}
          />
        </Field>
        <Field
          label="商户密钥"
          htmlFor={ids.secret}
          hint="保存后自动检查；密钥不会显示出来。"
          error={
            missingSecret ? "改了 Client ID，请同时填写这个应用的密钥" : null
          }
          live
        >
          <SecretInput
            id={ids.secret}
            value={secret}
            placeholder="留空保留现有密钥"
            invalid={missingSecret}
            onChange={(event) => setSecret(event.target.value)}
          />
        </Field>
        <Reveal show={Boolean(error)}>
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        </Reveal>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            ref={saveRef}
            type="submit"
            variant="primary"
            aria-disabled={!valid || busy || undefined}
            data-disabled={!valid || undefined}
          >
            {busy ? "正在保存…" : "保存配置"}
          </Button>
          {/* They grow in beside 保存配置 and fold away again. */}
          <RevealInline show={changed && !busy}>
            <Button variant="quiet" onClick={undo}>
              撤销修改
            </Button>
          </RevealInline>
          <span role="status" className="text-sm text-success">
            <RevealInline show={saved}>
              <span className="inline-flex items-center gap-1">
                <Check className="draw-tick size-4" aria-hidden="true" />
                已保存
              </span>
            </RevealInline>
          </span>
        </div>
      </form>
      <ChangeDialog
        preview={preview}
        busy={writes.update.isPending}
        note={note}
        onConfirm={() => commit(preview?.confirmationToken)}
        onCancel={() => {
          setPreview(null);
          setNote(null);
        }}
      />
    </Panel>
  );
}

function MerchantDetail({
  merchant,
  user,
  csrfToken,
  focusNext,
}: {
  merchant: Merchant;
  user: SessionUser;
  csrfToken: string;
  focusNext?: { current: boolean };
}) {
  // One layer of the page's Swap: its two parts apart as the page's are.
  return (
    <div className="flex flex-col gap-6 @wide/window:gap-8">
      <MerchantSummary merchant={merchant} user={user} focusNext={focusNext} />
      <PageSection
        title="配置"
        description="改名称不影响付款；换 Client ID 或密钥后，要检查通过才能继续付款和开放新红包。"
        action={<MerchantGuide />}
      >
        <MerchantForm
          key={merchant.id}
          merchant={merchant}
          user={user}
          csrfToken={csrfToken}
        />
      </PageSection>
    </div>
  );
}

/** What a 历史商户 needs its owner for, on its row; null when nothing. */
function legacyState(merchant: Merchant) {
  if (merchant.credentialVerification.status === "rejected")
    return { text: "凭证未通过", tone: "danger" as const };
  const pausedFor = merchantPausedFor(merchant);
  return pausedFor === "funds" || pausedFor === "quota"
    ? { text: "发放暂停", tone: "warning" as const }
    : null;
}

function LegacyRow({
  merchant,
  user,
}: {
  merchant: Merchant;
  user: SessionUser;
}) {
  const navigate = useNavigate();
  const usageQuery = useMerchantUsage(user.id, merchant.id);
  const usage = usageQuery.data;
  const state = legacyState(merchant);
  return (
    <li>
      <Squircle radius={radius.row}>
        {/* A real link: a modified click opens it in a new tab. */}
        <a
          href={`/merchant/${encodeURIComponent(merchant.id)}`}
          onClick={(event) =>
            onLinkClick(
              event,
              () =>
                void navigate({
                  to: "/merchant/$merchantId",
                  params: { merchantId: merchant.id },
                }),
            )
          }
          className="flex w-full items-center gap-3.5 p-3 text-left press hover:bg-fill-2"
        >
          <Squircle radius={11}>
            <span className="grid size-10 shrink-0 place-items-center bg-fill-2 text-ink-3">
              <KeyRound className="size-[18px]" aria-hidden="true" />
            </span>
          </Squircle>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate text-base font-medium text-ink">
              {merchant.label}
            </span>
            {/* What it still pays for comes first, whole; its Client ID is
                on its page, and here where there is room. */}
            <Swap id={usageQuery.isPending ? "reading" : "read"}>
              {usageQuery.isPending ? (
                <span className="flex h-5 items-center">
                  <Bone className="h-3.5 w-36" />
                </span>
              ) : (
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 text-sm text-ink-3 @wide/window:flex-nowrap">
                  <span className="shrink-0">
                    {usage
                      ? `${formatCount(usage.activities)} 个红包`
                      : "用量没有读到"}
                    {/* A phone has no room for it beside the chip; the
                        section says it over the list. */}
                    {usage && (
                      <span className="hidden @wide/window:inline">
                        用它付款
                      </span>
                    )}
                  </span>
                  {usage && usage.openPayments > 0 && (
                    <span className="shrink-0">
                      {formatCount(usage.openPayments)} 笔未完成
                    </span>
                  )}
                  <span className="hidden min-w-0 truncate font-mono @wide/window:inline">
                    {merchant.clientId}
                  </span>
                </span>
              )}
            </Swap>
          </span>
          {state && (
            <StatusChip tone={state.tone} dot>
              {state.text}
            </StatusChip>
          )}
          <ChevronRight
            className="lead-on size-5 shrink-0 text-ink-3"
            aria-hidden="true"
          />
        </a>
      </Squircle>
    </li>
  );
}

/**
 * 打赏卡 (docs/tip-design.md): tips at Credit 站 come into this 商户 too, so
 * one who has cards hears what changing or removing it does to them.
 */
function TipCardsNote({ user }: { user: SessionUser }) {
  const query = useMyTips(user.id);
  const { leaveTo } = useOmniboxController();
  const count = query.data?.cards.filter((card) => card.active).length ?? 0;
  return (
    <Reveal show={count > 0}>
      <PageSection
        title="打赏卡"
        action={
          <MoreLink href="/tips" onGo={() => void leaveTo({ to: "/tips" })}>
            我的打赏
          </MoreLink>
        }
      >
        <Panel className="p-5 text-sm text-ink-2">
          你有 {count} 张打赏卡在用，别人在 Credit
          站给你的打赏也进这个商户。换了商户，之后的打赏进新的商户；删掉商户，就只有开通🐟额
          PLUS 的人能用🐟额打赏你。
        </Panel>
      </PageSection>
    </Reveal>
  );
}

/**
 * 收到的付款 (docs/balance-design.md §16, 对方的收银台): what others paid
 * into this person's LDC 商户 through 转账, once Credit 站 said paid. Shown
 * only when there are some.
 */
function ReceivedPayments({ user }: { user: SessionUser }) {
  const query = useReceivedCheckouts(user.id, true);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
  });
  const items = (query.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <Reveal show={items.length > 0}>
      <PageSection
        title="收到的付款"
        description="别人转账时选“对方的收银台”付给你的。实收按你在 Credit 站的等级扣掉流转费。"
      >
        <div className="grid gap-2">
          <Panel as="ul" className="grid gap-0.5 p-1.5">
            {items.map((payment) => (
              <li
                key={payment.id}
                className="flex items-center gap-3 px-3 py-2.5"
              >
                <Avatar
                  name={payment.counterpart.displayName}
                  src={payment.counterpart.avatarUrl}
                  size={28}
                />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-sm text-ink">
                    {payment.counterpart.displayName} @
                    {payment.counterpart.username}
                    {payment.remark && ` · ${payment.remark}`}
                  </span>
                  <span className="text-xs text-ink-3 tabular-nums">
                    {clockLabel(payment.paidAt ?? payment.createdAt)}
                  </span>
                </span>
                <span className="shrink-0 text-sm text-ink tabular-nums">
                  {fishText(payment.amountMinor)} LDC
                </span>
              </li>
            ))}
          </Panel>
          <LazyListEnd
            list={list}
            done={`共 ${formatCount(items.length)} 笔`}
          />
        </div>
      </PageSection>
    </Reveal>
  );
}

function LegacyList({ items, user }: { items: Merchant[]; user: SessionUser }) {
  return (
    <PageSection
      title="历史商户"
      description="以前用过的商户。已开放的红包继续用它们付款，但不能用来开放新红包。"
    >
      <Panel as="ul" className="grid gap-0.5 p-1.5">
        {items.map((merchant) => (
          <LegacyRow key={merchant.id} merchant={merchant} user={user} />
        ))}
      </Panel>
    </PageSection>
  );
}

/** No current merchant yet: the full form, all three fields required. */
function CreateMerchant({
  user,
  csrfToken,
  focusNext,
}: {
  user: SessionUser;
  csrfToken: string;
  /**
   * Set while saving: the merchant panel that replaces this form focuses
   * its name (this form is gone by then, with its callbacks).
   */
  focusNext: { current: boolean };
}) {
  const writes = useMerchantWrites(user.id, csrfToken);
  const [label, setLabel] = useState("默认商户");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = writes.create.isPending;
  const ids = { label: useId(), client: useId(), secret: useId() };
  const idError = clientIdError(clientId);
  const valid = label.trim() && clientId.trim() && !idError && secret;
  const touched = label !== "默认商户" || clientId !== "" || secret !== "";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    setError(null);
    // Sent is sent: the merchant is configured even if the page is left.
    focusNext.current = true;
    writes.create.mutate(
      {
        requestId: crypto.randomUUID(),
        mode: "real",
        label: label.trim(),
        clientId: clientId.trim(),
        secret,
      },
      {
        onError: (failure) => {
          focusNext.current = false;
          setError(saveError(failure, "商户还没有配置"));
        },
      },
    );
  };
  return (
    <PageSection
      title="配置商户"
      description="用商户发红包前，先填好你在 Credit 站创建的集市应用。每个账号有一个当前商户。"
      action={<MerchantGuide />}
    >
      <LeaveGuard
        when={touched && !busy}
        message="商户配置还没保存，离开后填的内容会丢失。"
      />
      <Panel>
        <form className="flex flex-col gap-4 p-5" onSubmit={submit} noValidate>
          <Field
            label="商户名称"
            htmlFor={ids.label}
            error={label.trim() ? null : "请填写商户名称"}
            live
          >
            <TextInput
              id={ids.label}
              value={label}
              maxLength={100}
              invalid={!label.trim()}
              onChange={(event) => setLabel(event.target.value)}
            />
          </Field>
          <Field
            label="Client ID"
            htmlFor={ids.client}
            hint="在 Credit 站的集市应用里查看。"
            error={idError}
            live
          >
            <TextInput
              id={ids.client}
              value={clientId}
              mono
              autoComplete="off"
              spellCheck={false}
              invalid={Boolean(idError)}
              onChange={(event) => setClientId(event.target.value)}
            />
          </Field>
          <Field
            label="商户密钥"
            htmlFor={ids.secret}
            hint="保存后自动检查；密钥不会显示出来。"
          >
            <SecretInput
              id={ids.secret}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </Field>
          <Reveal show={Boolean(error)}>
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          </Reveal>
          <div className="pt-1">
            <Button
              type="submit"
              variant="primary"
              aria-disabled={!valid || busy || undefined}
              data-disabled={!valid || undefined}
            >
              {busy ? "正在保存…" : "保存配置"}
            </Button>
          </div>
        </form>
      </Panel>
    </PageSection>
  );
}

/**
 * /merchant LDC 商户配置, and /merchant/<编号> for one merchant (the
 * 历史商户 link there).
 */
export function MerchantView({ merchantId }: { merchantId?: string }) {
  const { user, csrfToken } = useIdentity();
  if (!user || !csrfToken) return null;
  return merchantId ? (
    <OneMerchant id={merchantId} user={user} csrfToken={csrfToken} />
  ) : (
    <Merchants user={user} csrfToken={csrfToken} />
  );
}

function OneMerchant({
  id,
  user,
  csrfToken,
}: {
  id: string;
  user: SessionUser;
  csrfToken: string;
}) {
  const query = useMerchant(user.id, id);
  const error = query.error;
  if (
    error instanceof ActivityRequestError &&
    (error.status === 404 || error.status === 403)
  )
    return <MessageView title="未找到商户" text="商户不存在，或者不是你的。" />;
  const merchant = query.data?.merchant;
  return (
    <PageLoad load={queryLoad(query)}>
      {merchant && (
        <Page>
          <PageHeader
            refreshable
            back={{ label: "LDC 商户配置", href: "/merchant" }}
            title={merchant.label}
            description={PAGE_NOTE}
          />
          <MerchantDetail
            merchant={merchant}
            user={user}
            csrfToken={csrfToken}
          />
        </Page>
      )}
    </PageLoad>
  );
}

function Merchants({
  user,
  csrfToken,
}: {
  user: SessionUser;
  csrfToken: string;
}) {
  const query = useMerchants(user.id);
  const items = query.data?.items ?? [];
  const current = items.find(
    (merchant) => merchant.id === query.data?.currentMerchantId,
  );
  const legacy = items.filter((merchant) => merchant.usageStatus === "legacy");
  const focusNext = useRef(false);
  return (
    <PageLoad load={queryLoad(query)}>
      <Page>
        <PageHeader refreshable title="LDC 商户配置" description={PAGE_NOTE} />
        {/* Saving the first merchant turns the form into its page in place. */}
        <Swap id={current?.id ?? "create"}>
          {current ? (
            <MerchantDetail
              key={current.id}
              merchant={current}
              user={user}
              csrfToken={csrfToken}
              focusNext={focusNext}
            />
          ) : (
            <CreateMerchant
              user={user}
              csrfToken={csrfToken}
              focusNext={focusNext}
            />
          )}
        </Swap>
        <TipCardsNote user={user} />
        <Reveal show={legacy.length > 0}>
          <LegacyList items={legacy} user={user} />
        </Reveal>
        {/* Last: it goes on loading as its end comes near. */}
        <ReceivedPayments user={user} />
      </Page>
    </PageLoad>
  );
}
