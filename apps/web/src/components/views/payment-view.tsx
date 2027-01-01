import {
  type AccountPaymentDetail,
  formatCount,
  type Merchant,
  type MerchantPaymentDetail,
  PAYMENT_LINE_MAX,
} from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Info,
  KeyRound,
  PauseCircle,
  UserRoundX,
} from "lucide-react";
import { useIsPresent } from "motion/react";
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useId,
  useRef,
  useState,
} from "react";
import { ActivityRequestError, refused } from "../../lib/activities";
import { activityPath, senderPagePath } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { cameFrom } from "../../lib/history-trail";
import { useMerchantIdentity, useMerchantWrites } from "../../lib/merchants";
import { scrollBehavior } from "../../lib/motion";
import {
  convertedPayment,
  failedPaymentNote,
  heldPaymentReason,
  merchantPausedFor,
  payoutLabel,
  quotaResumeWords,
  resendNote,
} from "../../lib/payment-display";
import {
  confirmedBy,
  needsMerchantKey,
  type PaymentStep,
  paymentAttempts,
  paymentKeys,
  paymentSteps,
  useAccountPayment,
} from "../../lib/payments";
import {
  afterWord,
  clockLabel,
  clockSeconds,
  fullTime,
  openingLabel,
} from "../../lib/roster-time";
import { type SessionUser, useIdentity } from "../../lib/session";
import { fullAmount } from "../../lib/units";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import {
  Callout,
  InfoList,
  Page,
  type PageBack,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { LeaveGuard } from "../shell/leave-guard";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { MoreLink } from "../ui/button-link";
import { CopyButton } from "../ui/copy-button";
import { Field, SecretInput, TextInput } from "../ui/field";
import { RollingText } from "../ui/morph-label";
import { PersonName } from "../ui/person";
import { Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { CreditMerchantLink, MerchantFixLink } from "./merchant-pause";
import { MessageView } from "./message-view";

const dotTones: Record<PaymentStep["tone"], string> = {
  done: "bg-success",
  now: "bg-warning ring-4 ring-warning-soft",
  warn: "bg-warning",
  stop: "bg-danger ring-4 ring-danger-soft",
};

/** What happened to the payment, oldest first, with where it stands now. */
export function Timeline({ steps }: { steps: PaymentStep[] }) {
  return (
    <ol className="arrive-rows grid">
      {steps.map((step, index) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: by place, not by its time: “等你确认”'s is each check's, and a new key would bring the step in again
          key={`${index}:${step.title}`}
          // The last step is where it stands now (the dot's colour says the
          // same to the eye).
          aria-current={index === steps.length - 1 ? "step" : undefined}
          className="relative grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 pb-4 last:pb-0"
        >
          {index < steps.length - 1 && (
            <span
              aria-hidden="true"
              className="absolute top-4 bottom-0 left-[calc(0.625rem-0.5px)] w-px bg-line-strong"
            />
          )}
          <span className="flex h-6 items-center justify-center">
            <span
              aria-hidden="true"
              className={cn("size-2.5 rounded-full", dotTones[step.tone])}
            />
          </span>
          <div className="grid min-w-0 gap-0.5">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span
                className={cn(
                  "text-base font-medium",
                  step.tone === "stop" ? "text-danger" : "text-ink",
                )}
              >
                {step.title}
              </span>
              <time
                dateTime={new Date(step.at).toISOString()}
                title={fullTime(step.at)}
                className="text-xs text-ink-3 tabular-nums"
              >
                {clockSeconds(step.at)}
              </time>
            </p>
            {step.detail && (
              <p className="text-sm text-pretty text-ink-2">{step.detail}</p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * From when to when a run of requests went on: its day once, if one; two
 * days are both named ("昨天 16:20 – 今天 00:15"); within a minute, one time.
 * On two lines, it breaks after the dash only.
 */
function Span({ from, until }: { from: number; until: number }) {
  const day = (at: number) => new Date(at).toDateString();
  const start = clockLabel(from);
  const end = clockLabel(until);
  if (start === end) return start;
  return (
    <>
      <span className="whitespace-nowrap">{start} –</span>{" "}
      <span className="whitespace-nowrap">
        {day(from) === day(until)
          ? end.replace(/^.* /, "")
          : openingLabel(until)}
      </span>
    </>
  );
}

/** Each request to LDC and each order check, as production's 处理记录. */
export function Attempts({
  payment,
  stacked = false,
  admin = false,
}: {
  payment: MerchantPaymentDetail;
  /** One field per line, for a narrow column (the admin detail pane). */
  stacked?: boolean;
  /** 网站管理: each request's HTTP status too. */
  admin?: boolean;
}) {
  const rows = paymentAttempts(payment, { admin });
  if (rows.length === 0)
    return (
      <Panel className="px-4 py-3 text-sm text-ink-3">
        本站还没有向 Credit 站发出请求。
      </Panel>
    );
  return (
    <Panel as="ul" className="grid px-4">
      {rows.map((attempt) => (
        <li
          key={attempt.id}
          className={cn(
            "grid gap-1 border-line border-b py-3 last:border-b-0",
            !stacked &&
              "@wide/window:grid-cols-[8.5rem_7.5rem_minmax(0,1fr)] @wide/window:items-baseline @wide/window:gap-4",
          )}
        >
          <time
            dateTime={new Date(attempt.at).toISOString()}
            className="text-sm text-ink-3 tabular-nums"
          >
            {attempt.until === null ? (
              clockSeconds(attempt.at)
            ) : (
              <Span from={attempt.at} until={attempt.until} />
            )}
          </time>
          <span className="text-sm font-medium text-ink">{attempt.action}</span>
          <span className="grid gap-0.5">
            <span className="text-sm text-ink">{attempt.result}</span>
            {attempt.note && (
              <span className="text-xs text-ink-3">{attempt.note}</span>
            )}
          </span>
        </li>
      ))}
    </Panel>
  );
}

/** What to do about it, and beside it the way there. */
function WayOut({ text, children }: { text: ReactNode; children: ReactNode }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span>{text}</span>
      {children}
    </span>
  );
}

/** 付款详情 of the claim's other payment, from the sender's own pages. */
function OtherPayment({ id, children }: { id: string; children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <MoreLink
      // Its text in line with the note's, on a line of its own.
      className="-my-1 -ml-2.5"
      href={`/payments/${id}`}
      onGo={() =>
        void navigate({ to: "/payments/$paymentId", params: { paymentId: id } })
      }
    >
      {children}
    </MoreLink>
  );
}

/**
 * 发放失败转入🐟额 (docs/claim-convert-design.md §8.4): why this payment is
 * not what it was, or not to its claimant, and the way to the other one.
 * 网站管理 has its own link there, in 转入记录.
 */
function ConversionNote({
  payment,
  admin,
}: {
  payment: MerchantPaymentDetail;
  admin: boolean;
}) {
  const { conversion } = payment;
  if (!conversion) return null;
  const who =
    payment.recipientProfile?.username ?? payment.recipientUsername ?? "";
  const missing = `LINUX DO Credit 站未找到 @${who} 的账户`;
  const note =
    conversion.via === "direct"
      ? {
          icon: CheckCircle2,
          tone: "success" as const,
          title: "已转入对方的🐟额",
          text: `${missing}。${admin ? "红包作者" : "你"}是站长，这份奖励不经过 Credit 站，系统已直接给对方的🐟额记 ${fullAmount(conversion.credit)} 🐟。`,
          other: "",
        }
      : conversion.role === "original"
        ? {
            icon: Info,
            title: "已改为转入🐟额",
            text: `${missing}，这一笔没有发出，已改为转入对方的🐟额。`,
            other: "转入的付款",
          }
        : {
            icon: Info,
            title: "改发到对方的🐟额",
            text: `${missing}。按这个红包的设置，这份奖励由${admin ? "红包作者" : "你"}的商户发给站长的 Credit 账户，Credit 站确认后系统给对方的🐟额记 ${fullAmount(conversion.credit)} 🐟。`,
            other: "原来的付款",
          };
  return (
    <Callout icon={note.icon} tone={note.tone} title={note.title}>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>{note.text}</span>
        {!admin && conversion.otherId && (
          <OtherPayment id={conversion.otherId}>{note.other}</OtherPayment>
        )}
      </span>
    </Callout>
  );
}

/**
 * Where the payment stands, in a sentence, and what its sender can do about
 * it: `merchant` is the one that pays it. `admin`: read from 网站管理, where
 * the 红包's sender is the one who can act. Turned into 🐟, the refused one
 * says only that; the one to the 站长 says it over its state.
 */
export function StateNote(props: {
  payment: MerchantPaymentDetail;
  merchant?: Merchant;
  admin?: boolean;
}) {
  const { payment, merchant, admin = false } = props;
  const role = payment.conversion?.role;
  // What its merchant waits for is part of the note only while it waits its
  // turn; a place moving up is not another note.
  const waitsFor =
    payment.status === "pending"
      ? `${merchant ? merchantPausedFor(merchant) : ""}:${payment.line?.stalled ? 1 : 0}`
      : "";
  // A payment moving on (发放中 → 已发放) changes its note in place.
  return (
    <Swap
      id={`${role ?? ""}:${payment.status}:${payment.reason ?? ""}:${payment.unknownOutcome ? 1 : 0}:${waitsFor}`}
    >
      <div className="grid gap-3">
        <ConversionNote payment={payment} admin={admin} />
        {role !== "original" && <StateNoteBody {...props} />}
      </div>
    </Swap>
  );
}

/** Until when the balance is waited for; known a minute after it ran out. */
function fundsStopWords(merchant: Merchant) {
  return merchant.fundsStopAt
    ? `${openingLabel(Date.parse(merchant.fundsStopAt))} 前仍不足，这笔会终止发放。`
    : "";
}

/**
 * 待发放, to its sender: a merchant sends one payment at a time, oldest
 * first, so what it waits for is its merchant's, or the payments before it
 * (docs/payout-line-design.md).
 */
function PendingNote({
  payment,
  merchant,
}: {
  payment: MerchantPaymentDetail;
  merchant: Merchant;
}) {
  const pausedFor = merchantPausedFor(merchant);
  if (pausedFor)
    return (
      <Callout tone="warning" icon={PauseCircle} title="等待发放">
        {pausedFor === "funds" ? (
          <WayOut
            text={`商户余额不足，发放已暂停。补足后系统会接着发放这一笔。${fundsStopWords(merchant)}`}
          >
            <CreditMerchantLink />
          </WayOut>
        ) : pausedFor === "credentials" ? (
          <WayOut text="商户的密钥未通过检查，更新后系统会接着发放这一笔。">
            <MerchantFixLink merchant={merchant}>去更新</MerchantFixLink>
          </WayOut>
        ) : (
          `今日在 Credit 站的发放额度已用完，${quotaResumeWords(merchant.quotaResumeAt)}接着发放。`
        )}
      </Callout>
    );
  const line = payment.line;
  const ahead = line?.ahead ?? 0;
  const before =
    ahead >= PAYMENT_LINE_MAX
      ? `${formatCount(PAYMENT_LINE_MAX)} 笔以上`
      : `${formatCount(ahead)} 笔`;
  return (
    // Its turn, and nothing moves: the payment before it is the 站长's to look
    // at (in no line any more), or sends are stopped. Not known here which.
    <Callout tone="warning" icon={Clock3} title="等待发放">
      {ahead > 0
        ? line?.stalled
          ? `前面还有 ${before}，排在最前的一笔还没有处理完，处理完后系统会接着发放。不会重复付款。`
          : `前面还有 ${before}，按先后一笔一笔发放。系统会自动发出，不会重复付款。`
        : line?.stalled
          ? "等待的时间比平时长。系统会自动发出这笔 LDC，不会重复付款。"
          : "本站会自动通过 Credit 站发出这笔 LDC，不会重复付款。"}
    </Callout>
  );
}

function StateNoteBody({
  payment,
  merchant,
  admin = false,
}: {
  payment: MerchantPaymentDetail;
  merchant?: Merchant;
  admin?: boolean;
}) {
  const reason = heldPaymentReason(payment, admin ? "admin" : "sender");
  if (payment.status === "confirmed")
    return (
      <Callout tone="success" icon={CheckCircle2}>
        {payment.confirmedAt
          ? `${clockSeconds(Date.parse(payment.confirmedAt))} ${confirmedBy(payment)}。`
          : `${confirmedBy(payment)}。`}
      </Callout>
    );
  // Its claimant's time is over, and the 5-minute job converts it.
  if (payment.status === "pending" && payment.convertsAfter)
    return (
      <Callout tone="warning" icon={Clock3} title="正在转入🐟额">
        LINUX DO Credit 站未找到 @
        {payment.recipientProfile?.username ?? payment.recipientUsername}{" "}
        的账户，系统将在几分钟内把这份奖励转入对方的🐟额。
      </Callout>
    );
  // 待重新发送: its claimant still can, nothing is wrong with it.
  if (payment.status === "attention" && payment.resendUntil)
    return (
      <Callout tone="warning" icon={UserRoundX} title={reason}>
        这笔付款不会自动重新发送，也不会重复付款。
      </Callout>
    );
  // Credit 站 has no such 集市应用 any more: another one pays it.
  if (payment.status === "attention" && payment.reason === "configuration")
    return (
      <Callout tone="danger" icon={KeyRound} title={reason}>
        {admin || !merchant ? (
          "要等红包作者给商户换一个集市应用，检查通过后自动继续。"
        ) : (
          <WayOut text="在 Credit 站新建一个集市应用，把 LDC 商户的 Client ID 和密钥都换成新的，检查通过后自动继续。只换密钥不会继续。">
            <MerchantFixLink merchant={merchant}>去更换</MerchantFixLink>
          </WayOut>
        )}
      </Callout>
    );
  if (payment.status === "attention")
    return (
      <Callout tone="danger" icon={AlertTriangle} title={reason}>
        这笔付款不会自动重新发送，也不会重复付款。
      </Callout>
    );
  // 发放失败: a claim's payment past its resend (docs/redesign/07 §8), or
  // short of funds through the whole wait (docs/payout-stop-design.md §4).
  if (payment.status === "failed")
    return (
      <Callout icon={UserRoundX} title="发放失败">
        {failedPaymentNote(payment)}
        {admin
          ? "这笔 LDC 没有付出去，还在红包作者的商户里。"
          : payment.reason === "funds"
            ? "这笔 LDC 没有付出去。"
            : "这笔 LDC 没有付出去，还在你的商户里。"}
      </Callout>
    );
  if (payment.status === "waiting" && payment.config?.canRepairCredentials)
    return (
      <Callout tone="warning" icon={KeyRound} title={reason}>
        {admin
          ? "这笔付款用的是更换前的集市应用，它的密钥失效了。要等红包作者在付款详情里填上它现在的密钥后继续。"
          : "这笔付款用的是更换前的集市应用。在下面填写它现在的密钥后继续。"}
      </Callout>
    );
  // The current merchant's 密钥 failed its check: the sender fixes it on
  // the merchant page.
  if (needsMerchantKey(payment))
    return (
      <Callout tone="warning" icon={KeyRound} title={reason}>
        {admin || !merchant ? (
          "要等红包作者更新商户密钥，检查通过后继续。"
        ) : (
          <WayOut text="到 LDC 商户配置更新密钥，检查通过后自动继续。">
            <MerchantFixLink merchant={merchant}>去更新</MerchantFixLink>
          </WayOut>
        )}
      </Callout>
    );
  const next = payment.nextSendAt ?? payment.nextQueryAt ?? payment.nextRunAt;
  const nextAt = next ? afterWord(clockLabel(Date.parse(next))) : null;
  if (payment.status === "waiting" && merchant && payment.reason === "funds")
    return (
      <Callout
        tone="warning"
        icon={PauseCircle}
        title="商户余额不足，发放已暂停"
      >
        <WayOut
          text={`在 Credit 站补足余额后自动继续${nextAt ? `，下次尝试约在${nextAt}` : ""}。${fundsStopWords(merchant)}`}
        >
          <CreditMerchantLink />
        </WayOut>
      </Callout>
    );
  if (payment.status === "waiting" && merchant && payment.reason === "quota")
    return (
      <Callout
        tone="warning"
        icon={PauseCircle}
        title="今日在 Credit 站的发放额度已用完，发放已暂停"
      >
        {quotaResumeWords(merchant.quotaResumeAt)}自动继续，不需要在这里操作。
      </Callout>
    );
  if (payment.status === "waiting")
    return (
      <Callout tone="warning" icon={PauseCircle} title={reason}>
        条件满足后自动继续{nextAt ? `，下次尝试约在${nextAt}` : ""}
        。不需要在这里操作。
      </Callout>
    );
  const again = resendNote(payment);
  if (again) {
    const nextQuery = Date.parse(payment.nextQueryAt ?? "");
    return (
      <Callout tone="warning" icon={Clock3} title={again.title ?? reason}>
        {again.text}
        {payment.resend?.after === "unknown" && nextQuery > Date.now()
          ? `；下次核对约在${afterWord(clockLabel(nextQuery))}`
          : ""}
        。
      </Callout>
    );
  }
  if (payment.status === "reconciling" || payment.unknownOutcome)
    return (
      <Callout
        tone="warning"
        icon={Clock3}
        title={reason ?? "付款结果不明，正在核对原订单。"}
      >
        查清之前不会重新发送，不会重复付款
        {nextAt ? `；下次核对约在${nextAt}` : ""}。
      </Callout>
    );
  if (payment.status === "pending" && merchant && !payment.reason)
    return <PendingNote payment={payment} merchant={merchant} />;
  return (
    <Callout tone="warning" icon={Clock3} title={reason ?? "正在发放"}>
      本站会自动通过 Credit 站发出这笔 LDC，不会重复付款。
    </Callout>
  );
}

/**
 * 更新原来集市应用的密钥: the order went out through the merchant's previous app
 * (Client ID changed since), and that app's 密钥 was rejected. Giving its
 * current 密钥 lets the site check and send the original order — never a
 * new one (production: canRepairCredentials).
 */
function RepairCredential({
  detail,
  user,
  csrfToken,
  onRepaired,
}: {
  detail: AccountPaymentDetail;
  user: SessionUser;
  csrfToken: string;
  onRepaired: () => void;
}) {
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const writes = useMerchantWrites(user.id, csrfToken, detail.merchant.id);
  const repair = writes.repairPaymentCredentials;
  const busy = repair.isPending;
  const ids = { client: useId(), secret: useId() };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!secret || busy) return;
    setError(null);
    repair.mutate(
      {
        taskId: detail.payment.id,
        input: {
          requestId: crypto.randomUUID(),
          version: detail.merchant.version,
          secret,
        },
      },
      {
        onSuccess: () => {
          setSecret("");
          onRepaired();
        },
        onError: (failure) =>
          setError(
            failure instanceof ActivityRequestError && failure.status === 429
              ? "尝试过于频繁，请稍后再试。"
              : refused(failure) && failure.message
                ? failure.message
                : "保存没有完成：网络或服务出了问题，原来集市应用的密钥没有更新。可以再试一次。",
          ),
      },
    );
  };
  return (
    <PageSection
      title="更新原来集市应用的密钥"
      description="只用于这笔付款原来的集市应用，不会改动当前商户。"
    >
      <LeaveGuard
        when={secret.length > 0 && !busy}
        message="原来集市应用的密钥还没保存，离开后要重新填写。"
      />
      <Panel>
        <form className="grid gap-4 p-5" onSubmit={save} noValidate>
          <Field label="原来的 Client ID" htmlFor={ids.client}>
            <TextInput
              id={ids.client}
              mono
              readOnly
              value={detail.payment.config?.effectiveClientId ?? ""}
            />
          </Field>
          <Field
            label="原来的密钥"
            htmlFor={ids.secret}
            hint="在 Credit 站的这个应用里查看现在的密钥。保存后自动检查，密钥不会显示出来。"
          >
            <SecretInput
              id={ids.secret}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <div>
            <Button
              type="submit"
              variant="primary"
              aria-disabled={!secret || busy || undefined}
              data-disabled={!secret || undefined}
            >
              {busy ? "正在保存…" : "保存密钥"}
            </Button>
          </div>
        </form>
      </Panel>
    </PageSection>
  );
}

/**
 * /payments/<编号> 付款详情: one payment of the account's 红包 — who gets
 * it, where it stands, how it got there, and the numbers to quote when
 * asking about it. There is no retry button: the site retries and checks on
 * its own, and never pays twice.
 */
export function PaymentView({ id }: { id: string }) {
  const { user, csrfToken } = useIdentity();
  if (!user || !csrfToken) return null;
  return <Payment id={id} user={user} csrfToken={csrfToken} />;
}

function Payment({
  id,
  user,
  csrfToken,
}: {
  id: string;
  user: SessionUser;
  csrfToken: string;
}) {
  const queryClient = useQueryClient();
  const { identity } = useMerchantIdentity(user.id);
  const query = useAccountPayment(user.id, id);
  // After 保存密钥 its section is gone: focus (and reading) moves to
  // the payment's new state.
  const stateRef = useRef<HTMLDivElement>(null);
  const present = useIsPresent();
  const here = useRef(present);
  here.current = present;
  const { leaveTo } = useOmniboxController();
  const error = query.error;
  if (
    error instanceof ActivityRequestError &&
    (error.status === 404 || error.status === 403)
  )
    return <MessageView title="未找到付款" text="付款不存在，或者不是你的。" />;
  const detail = query.data;

  return (
    <PageLoad load={queryLoad(query)}>
      {detail && (
        <PaymentPage
          detail={detail}
          stateRef={stateRef}
          repair={
            detail.payment.config?.canRepairCredentials ? (
              <RepairCredential
                detail={detail}
                user={user}
                csrfToken={csrfToken}
                onRepaired={() => {
                  void queryClient
                    .invalidateQueries({
                      queryKey: paymentKeys.detail(identity, id),
                    })
                    .then(() => {
                      // Not from a page that is already leaving.
                      if (!here.current) return;
                      stateRef.current?.focus({ preventScroll: true });
                      stateRef.current?.scrollIntoView({
                        block: "nearest",
                        behavior: scrollBehavior(),
                      });
                    });
                  void queryClient.invalidateQueries({
                    queryKey: paymentKeys.list(identity),
                  });
                }}
              />
            ) : null
          }
          onOpenActivity={() =>
            void leaveTo({ to: "activity", id: detail.activity.id })
          }
        />
      )}
    </PageLoad>
  );
}

/**
 * Where this payment was opened from, so 返回 goes there: the 红包's own
 * 付款记录 (🧾), its page (the 名单's payment state), else /payments.
 */
function usePaymentBack(activity: AccountPaymentDetail["activity"]): PageBack {
  const router = useRouter();
  const [back] = useState(() => {
    const index = router.history.location.state.__TSR_index;
    const records = senderPagePath(activity.id, "payments");
    if (cameFrom(index, records)) return { label: "付款记录", href: records };
    const own = activityPath(activity.id);
    if (cameFrom(index, own)) return { label: activity.title, href: own };
    return { label: "付款记录", href: "/payments" };
  });
  return back;
}

function PaymentPage({
  detail,
  stateRef,
  repair,
  onOpenActivity,
}: {
  detail: AccountPaymentDetail;
  stateRef: RefObject<HTMLDivElement | null>;
  repair: ReactNode;
  onOpenActivity: () => void;
}) {
  const { payment, merchant, activity } = detail;
  const verb = activity.draw ? "中奖" : "领取";
  const recipient = payment.recipientProfile ?? {
    username:
      payment.usernameCorrection?.correctedUsername ??
      payment.recipientUsername ??
      payment.recipientId,
    displayName:
      payment.usernameCorrection?.correctedUsername ??
      payment.recipientUsername ??
      payment.recipientId,
    avatarUrl: null,
  };
  const orderClientId = payment.config?.effectiveClientId ?? merchant.clientId;
  const state = payoutLabel(payment);
  const converted = convertedPayment(payment);
  const steps = paymentSteps(payment, {
    draw: activity.draw,
    recipient: recipient.displayName,
  });
  const back = usePaymentBack(activity);

  return (
    <Page>
      <PageHeader
        refreshable
        back={back}
        title={
          converted
            ? `转入 ${recipient.displayName} 的🐟额`
            : `付给 ${recipient.displayName}`
        }
        description={`${activity.title} · ${clockSeconds(Date.parse(payment.createdAt))} ${payment.conversion?.role === "payment" ? "改为转入🐟额" : verb}`}
      />
      <Panel className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5">
        <div className="flex items-center gap-4">
          <Avatar
            name={recipient.displayName}
            src={recipient.avatarUrl}
            size={48}
          />
          {/* Two lines, each sharing its width: a large amount takes none
              from the @用户名, which is whole (the payment is asked about
              by it). */}
          <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-1">
            <div className="flex items-baseline justify-between gap-3">
              <p className="flex min-w-0 text-lg font-semibold text-ink">
                <PersonName
                  name={recipient.displayName}
                  username={recipient.username}
                  avatarUrl={recipient.avatarUrl}
                />
              </p>
              <p className="shrink-0 text-2xl font-semibold text-ink tabular-nums">
                <RollingText arrive text={fullAmount(payment.amount)} />
                <span className="ml-1 text-sm font-medium text-ink-3">LDC</span>
              </p>
            </div>
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
                @{recipient.username}
              </p>
              <StatusChip tone={state.tone} dot>
                {state.text}
              </StatusChip>
            </div>
          </div>
        </div>
        <div ref={stateRef} tabIndex={-1} className="text-pretty outline-none">
          <StateNote payment={payment} merchant={merchant} />
        </div>
      </Panel>

      {repair}

      <PageSection title="经过">
        <Panel className="p-5">
          <Timeline steps={steps} />
        </Panel>
      </PageSection>

      <PageSection
        title="订单"
        description="向站长询问这笔付款时，提供本站业务号。"
      >
        <InfoList
          items={[
            {
              label: "红包",
              value: (
                <Squircle radius={radius.row}>
                  <button
                    type="button"
                    onClick={onOpenActivity}
                    className="-mx-1.5 inline-flex max-w-full items-center gap-0.5 px-1.5 text-left text-ink hover:bg-fill-2"
                  >
                    <span className="truncate">{activity.title}</span>
                    <ChevronRight
                      className="size-4 shrink-0 text-ink-3"
                      aria-hidden="true"
                    />
                  </button>
                </Squircle>
              ),
            },
            {
              label: "本站业务号",
              value: (
                <span className="font-mono text-sm">{payment.businessNo}</span>
              ),
              action: (
                <CopyButton value={payment.businessNo} label="本站业务号" />
              ),
            },
            // Only once there is one: until then 经过 says where it stands.
            ...(payment.externalOrderId
              ? [
                  {
                    label: "Credit 订单号",
                    value: (
                      <span className="font-mono text-sm">
                        {payment.externalOrderId}
                      </span>
                    ),
                    action: (
                      <CopyButton
                        value={payment.externalOrderId}
                        label="Credit 订单号"
                      />
                    ),
                  },
                ]
              : []),
            {
              label: "付款商户",
              value: (
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span>{merchant.label}</span>
                  <span className="font-mono text-sm text-ink-3">
                    {orderClientId}
                  </span>
                </span>
              ),
              note:
                orderClientId !== merchant.clientId
                  ? `订单用的是更换前的 Client ID；商户现在是 ${merchant.clientId}。`
                  : undefined,
            },
          ]}
        />
      </PageSection>

      <PageSection
        title="处理记录"
        description={
          payment.nextAttemptsCursor
            ? "最近 20 次向 Credit 站发出的付款请求和查单。"
            : "本站每次向 Credit 站发出的付款请求和查单。"
        }
      >
        <Attempts payment={payment} />
      </PageSection>
    </Page>
  );
}
