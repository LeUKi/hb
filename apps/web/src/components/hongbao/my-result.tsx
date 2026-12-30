import {
  type ActivityPoints,
  formatCount,
  formatDisplayAmount,
  PAYMENT_RESEND_MINUTES,
  type PaymentState,
  type PaymentView,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Lock, UserRoundX, X } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ActivityRequestError } from "../../lib/activities";
import {
  useConvertPayment,
  useReadClaimAgain,
  useResendPayment,
} from "../../lib/claims";
import { SiteLinkContext, useEmbedded } from "../../lib/embedded";
import type { HongbaoActivity, Mine } from "../../lib/hongbao";
import {
  failedPaymentNote,
  fundsWaitNote,
  paymentReason,
  payoutLabel,
  quotaNote,
  refusedNote,
} from "../../lib/payment-display";
import { usePointsDetail } from "../../lib/points";
import { pointsFailureWords } from "../../lib/points-words";
import { clockLabel, clockSeconds } from "../../lib/roster-time";
import { useIdentity } from "../../lib/session";
import type { RosterTitle } from "../../lib/titles";
import { amountText, fullAmount, fullAmountText } from "../../lib/units";
import { useBefore } from "../../lib/use-before";
import { useLineResumed, useLineWords } from "../../lib/use-payment-line";
import { Callout } from "../page/page";
import { Bone } from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { WindowDialog } from "../shell/window-dialog";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { ButtonLink, MoreLink } from "../ui/button-link";
import { FishMark } from "../ui/fish";
import { NoteMarkdown } from "../ui/markdown";
import { MorphLabel, RollingText } from "../ui/morph-label";
import { PersonName } from "../ui/person";
import { Reveal, Swap } from "../ui/reveal";
import { Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { useNow } from "./clock";
import { Countdown } from "./cover-data";
import { CreditVerify } from "./credit-verify";
import { GatheredAmount, secondsLeft } from "./opening";
import { openingTimes } from "./opening-fx";
import { TitleBadge } from "./title-badge";

/** A 🐟额红包's share: in 🐟额 already, and the way on to Credit. */
function FishStored() {
  const navigate = useNavigate();
  // In the forum's mini app: 转出 is on 红包站.
  const embedded = useEmbedded();
  return (
    <span className="inline-flex items-center gap-1">
      <StatusChip size="md" tone="success" dot>
        已存入🐟额
      </StatusChip>
      {!embedded && (
        <MoreLink
          href="/balance"
          onGo={() => void navigate({ to: "/balance" })}
        >
          转出
        </MoreLink>
      )}
    </span>
  );
}

function PaymentStatus({ payment }: { payment: PaymentView }) {
  const label = payoutLabel(payment);
  return (
    <StatusChip size="md" tone={label.tone} dot>
      {label.text}
    </StatusChip>
  );
}

// The claimant's side of a payment that is held up, when the server gives
// no reason (or one with no words of its own). 发放失败's are in
// failedPaymentNote, beside the sender's.
const paymentReasons: Partial<Record<PaymentState, string>> = {
  reconciling: "还不确定这笔奖励有没有发出，系统正在核对。",
  waiting: "奖励暂未发放，系统将自动重试。",
  attention: "发放已暂停，等待红包作者处理。",
};

/**
 * The reasons whose words are written for the claimant. The others
 * (上游返回非成功 HTTP 状态, 原单恢复授权…) are the operator's: a claimant
 * sees the plain line for the payment's state instead.
 */
const claimantReasons = new Set(["recipient", "credentials"]);

/** Into 🐟额, done (docs/claim-convert-design.md §2.1), and the way there. */
function ConvertedNote({ amount, credit }: { amount: string; credit: string }) {
  const navigate = useNavigate();
  // In the 社区's mini app: 🐟额 is on 红包站.
  const embedded = useEmbedded();
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-1 text-sm text-ink-2">
      <span>
        {fullAmountText(amount)}，转入🐟额 {fullAmount(credit)} 🐟
      </span>
      {!embedded && (
        <MoreLink
          href="/balance"
          onGo={() => void navigate({ to: "/balance" })}
        >
          查看🐟额
        </MoreLink>
      )}
    </p>
  );
}

/**
 * On its way into 🐟额, with nothing holding it up: that it starts soon, or
 * what it brings. Otherwise the payment's own reason is said, as any other.
 */
function convertingText(payment: PaymentView, amount: string) {
  const { conversion } = payment;
  if (conversion?.status === "waiting")
    return "LINUX DO Credit 站未找到你的账户，系统将在几分钟内把这份奖励转入你的🐟额。";
  return conversion?.status === "sending" &&
    payment.status !== "attention" &&
    !(payment.reason && claimantReasons.has(payment.reason)) &&
    payment.reason !== "quota" &&
    payment.reason !== "funds"
    ? `${fullAmountText(amount)} 正在转入你的🐟额，LINUX DO Credit 站确认后到账 ${fullAmount(conversion.credit)} 🐟。`
    : null;
}

/**
 * 待发放: where it stands in its merchant's line, and about how long that
 * takes (docs/payout-line-design.md §4). The place comes a moment after the
 * claim, so it opens in; its figures roll, and the sentence cross-fades
 * only when it says something else.
 */
function LineNote({ activityId }: { activityId: string }) {
  const words = useLineWords(activityId);
  return (
    <Reveal show={words !== null}>
      <div className="flex flex-col items-center gap-1">
        <p className="text-sm text-ink-2">
          <MorphLabel fit={false}>
            <RollingText key={words?.form} text={words?.text ?? ""} />
          </MorphLabel>
        </p>
        <Reveal show={words?.leave ?? false}>
          <p className="text-xs text-ink-3">可以离开这个页面，不影响到账。</p>
        </Reveal>
      </div>
    </Reveal>
  );
}

/** Under the status: why it waits, or when it was confirmed. */
function PaymentNote({
  payment,
  amount,
  activityId,
  resending,
}: {
  payment: PaymentView;
  amount: string;
  activityId: string;
  /** Sent again from this card, and not through yet. */
  resending: boolean;
}) {
  if (payment.conversion?.status === "done")
    return <ConvertedNote amount={amount} credit={payment.conversion.credit} />;
  const converting = convertingText(payment, amount);
  if (converting) return <p className="text-sm text-ink-2">{converting}</p>;
  if (
    payment.status === "pending" &&
    !payment.reason &&
    !payment.conversion &&
    !resending
  )
    return <LineNote activityId={activityId} />;
  const text =
    payment.status === "confirmed"
      ? payment.confirmedAt
        ? `${clockSeconds(Date.parse(payment.confirmedAt))} 确认到账`
        : null
      : resending || payment.reason === "resend"
        ? // Seconds as a rule, and hours while 暂停付款 is on: no time said.
          "正在重新发送，发出后这里会更新。"
        : payment.status === "failed"
          ? failedPaymentNote(payment, "claimant")
          : payment.reason === "quota"
            ? quotaNote(payment.quotaResumeAt)
            : payment.reason === "funds"
              ? payment.fundsStopAt
                ? fundsWaitNote(payment.fundsStopAt)
                : paymentReason("funds", null)
              : (refusedNote(payment) ??
                (payment.reason && claimantReasons.has(payment.reason)
                  ? paymentReason(payment.reason, null)
                  : null) ??
                paymentReasons[payment.status]);
  return text ? <p className="text-sm text-ink-2">{text}</p> : null;
}

/** Where a LINUX DO Credit account is opened. */
const CREDIT_URL = "https://credit.linux.do";

/**
 * 收款人不存在: the upstream knows no Credit account for the viewer. Past
 * its resend it ends 未发出 (failed), and says so the same way.
 */
const heldForAccount = (payment: PaymentView) =>
  (payment.status === "attention" || payment.status === "failed") &&
  payment.reason === "recipient";

/**
 * The payment as it stands this moment: where 转入🐟额 could be chosen and
 * the time is over, the system is to do it within minutes
 * (docs/claim-convert-design.md §8.2). The card says so in place, and the
 * claim is read once more, for what the server makes of it.
 */
function usePaymentNow(payment: PaymentView | null, activityId: string) {
  const identity = useIdentity();
  const readAgain = useReadClaimAgain(identity.user?.id ?? "", activityId);
  const offer = payment?.resendUntil ? payment.convert : undefined;
  const open = useBefore(
    payment?.resendUntil && offer ? Date.parse(payment.resendUntil) : 0,
  );
  const over = Boolean(payment && offer && !open);
  useEffect(() => {
    if (over) readAgain();
  }, [over, readAgain]);
  if (!payment || !offer || !over) return payment;
  const { convert: _, resendUntil: _until, ...rest } = payment;
  return {
    ...rest,
    status: "pending" as const,
    reason: null,
    conversion: {
      status: "waiting" as const,
      credit: offer.credit,
      feePercent: offer.feePercent,
      creditedAt: null,
    },
  };
}

/** "4:32" until then, ticking. */
function ResendCountdown({ to }: { to: number }) {
  const left = Math.max(0, Math.ceil((to - useNow(1000)) / 1000));
  return (
    <span className="font-mono tabular-nums">
      {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
    </span>
  );
}

/** 重新发送 or 转入🐟额, as the card that offers it sees it. */
type HeldChoice = {
  /** Signed in here, so it can be sent from this page. */
  ready: boolean;
  pending: boolean;
  /** Opens the confirm. */
  ask: () => void;
};

/**
 * 重新发送 asks first (the user, 2026-11-11): a payment is sent again only
 * once, so the person says their account is ready before it goes. One
 * wording for every 三方积分, which issuers do not write, and the same shape
 * for Credit.
 *
 * MyResult keeps it, not the card with the button: a resend that lands
 * turns that card into the payment's line at once (and a refusal can turn
 * it into 发放失败), so the confirm outlives the card. It stays open and
 * busy until the page shows the answer, says a failure inside with 再试一次
 * (07 §1), and fades out over the new line (sweep 2026-11-21).
 */
function useResend({
  activityId,
  claimId,
  account,
  amount,
  converts,
  onResent,
  onGone,
}: {
  activityId: string;
  claimId: string | null;
  /** "已在 x.com 开设账户", "已注册 LINUX DO Credit 账户". */
  account: string;
  /** "12.50 LDC", "300 星星". */
  amount: string;
  /** Refused again, it goes into 🐟额 (docs/claim-convert-design.md §8.2). */
  converts: boolean;
  onResent: () => void;
  /** Closed after its card went away: put focus somewhere useful. */
  onGone: () => void;
}) {
  const identity = useIdentity();
  const resend = useResendPayment(
    identity.user?.id ?? "",
    identity.csrfToken ?? "",
    activityId,
  );
  const [asking, setAsking] = useState(false);
  // What a second refusal does, as it was when asked: the sentence stays
  // while the card turns into the next line under the confirm.
  const [asked, setAsked] = useState(converts);
  const pending = resend.isPending;
  const failure = resend.error;
  const error = failure
    ? failure instanceof ActivityRequestError
      ? failure.message
      : "重新发送没有完成，请稍后再试。"
    : null;
  // Refused for good (too late, sent once already, not needed): trying
  // again cannot change it, and the card under it says so already.
  const final =
    failure instanceof ActivityRequestError && failure.status === 409;
  const close = () => {
    if (!pending) setAsking(false);
  };
  const send = () => {
    if (pending || !claimId) return;
    resend.mutate(
      { claimId },
      {
        onSuccess: () => {
          onResent();
          setAsking(false);
        },
      },
    );
  };
  const dialog = (
    <ConfirmDialog
      open={asking}
      onClose={close}
      onClosed={() => {
        resend.reset();
        onGone();
      }}
      busy={pending}
      title="确定重新发送？"
      text={`重新发送仅限一次。请先确认你${account}；若仍未找到你的账户，${
        asked
          ? `系统将把这份 ${amount} 奖励自动转入你的🐟额。`
          : `本次 ${amount} 奖励发放将终止。`
      }`}
      error={error}
      actions={
        final ? (
          <Button onClick={close}>关闭</Button>
        ) : (
          <>
            <Button aria-disabled={pending || undefined} onClick={close}>
              再等等
            </Button>
            <Button
              variant="primary"
              aria-disabled={pending || undefined}
              onClick={send}
            >
              {pending ? "正在重新发送…" : error ? "再试一次" : "重新发送"}
            </Button>
          </>
        )
      }
    />
  );
  return {
    ready: Boolean(identity.user && identity.csrfToken && claimId),
    pending,
    ask: () => {
      if (pending) return;
      setAsked(converts);
      setAsking(true);
    },
    dialog,
  };
}

/**
 * 转入🐟额, asked first as 重新发送 is (docs/claim-convert-design.md §8.2):
 * what it brings is the number shown, and the server refuses when it is no
 * longer that. Its confirm outlives the card too.
 */
function useConvert({
  activityId,
  claimId,
  amount,
  offer: current,
  onGone,
}: {
  activityId: string;
  claimId: string | null;
  /** "18.80". */
  amount: string;
  /** What it brings now; undefined once it cannot be chosen. */
  offer: PaymentView["convert"];
  onGone: () => void;
}) {
  const identity = useIdentity();
  const convert = useConvertPayment(
    identity.user?.id ?? "",
    identity.csrfToken ?? "",
    activityId,
  );
  // Asked with these numbers: they stay as the card turns into the next
  // line under the confirm.
  const [asked, setAsked] = useState<PaymentView["convert"]>();
  const [asking, setAsking] = useState(false);
  const offer = asked ?? current;
  const pending = convert.isPending;
  const failure = convert.error;
  const error = failure
    ? failure instanceof ActivityRequestError
      ? failure.message
      : "转入没有完成，请稍后再试。"
    : null;
  // Refused as it stands (not needed, closed, other numbers now): the same
  // press again would be refused the same.
  const final =
    failure instanceof ActivityRequestError && failure.status === 409;
  const close = () => {
    if (!pending) setAsking(false);
  };
  const send = () => {
    if (pending || !claimId || !offer) return;
    convert.mutate(
      { claimId, credit: offer.credit },
      { onSuccess: () => setAsking(false) },
    );
  };
  const dialog = (
    <ConfirmDialog
      open={asking}
      onClose={close}
      onClosed={() => {
        convert.reset();
        setAsked(undefined);
        onGone();
      }}
      busy={pending}
      title="确定转入🐟额？"
      text={
        offer
          ? `这份 ${fullAmountText(amount)} 奖励将转入你在红包站的🐟额，扣除 ${offer.feePercent}% 的分发费（${fullAmountText(offer.fee)}）后到账 ${fullAmount(offer.credit)} 🐟。转入后不能改为发到 Credit 账户。以后想换成 LDC，可以注册 Credit 账户后从🐟额转出，Credit 站会再收一次分发费。`
          : ""
      }
      error={error}
      actions={
        final ? (
          <Button onClick={close}>关闭</Button>
        ) : (
          <>
            <Button aria-disabled={pending || undefined} onClick={close}>
              取消
            </Button>
            <Button
              variant="primary"
              aria-disabled={pending || undefined}
              onClick={send}
            >
              {pending ? "正在转入…" : error ? "再试一次" : "转入🐟额"}
            </Button>
          </>
        )
      }
    />
  );
  return {
    pending,
    ask: () => {
      if (pending || !current) return;
      setAsked(current);
      setAsking(true);
    },
    dialog,
  };
}

function ResendButton({ resend }: { resend: HeldChoice }) {
  return (
    <Button
      variant="primary"
      size="sm"
      aria-haspopup="dialog"
      aria-disabled={resend.pending || undefined}
      onClick={resend.ask}
    >
      {resend.pending ? "正在重新发送…" : "重新发送"}
    </Button>
  );
}

/**
 * No Credit account yet: within PAYMENT_RESEND_MINUTES of the upstream's
 * answer the viewer may open one and send the payment again, once (api:
 * payments/resend.ts, user's rule); past that it is not paid. Where its
 * sender allows it, they may have it in 🐟额 instead, and past that it goes
 * there by itself (docs/claim-convert-design.md §8.2).
 */
function NoCreditAccount({
  payment,
  amount,
  resend,
  convert,
}: {
  payment: PaymentView;
  amount: string;
  resend: HeldChoice;
  convert: Pick<HeldChoice, "pending" | "ask">;
}) {
  const until = payment.resendUntil ? Date.parse(payment.resendUntil) : 0;
  const open = useBefore(until);
  if (!open || !resend.ready) return <NotResent />;
  const offer = payment.convert;
  return (
    <Callout
      tone="warning"
      icon={UserRoundX}
      title="未找到你的 LINUX DO Credit 账户"
      className="w-full text-left"
    >
      <p>
        {offer
          ? `LINUX DO Credit 站未找到你的账户，${fullAmountText(amount)} 奖励暂未发放。你可以注册 Credit 账户后重新发送，也可以把这份奖励转入你在红包站的🐟额。两种方式只能选一种，选定后不能更改。`
          : `LINUX DO Credit 站未找到你的账户，${fullAmountText(amount)} 奖励暂未发放。请先注册 Credit 账户，确认注册完成后点“重新发送”；重新发送仅限一次。`}
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <ButtonLink href={CREDIT_URL} variant="secondary" className="gap-1.5">
          注册 Credit 账户
          <ArrowUpRight aria-hidden="true" />
        </ButtonLink>
        <ResendButton resend={resend} />
        {offer && (
          <Button
            variant="primary"
            size="sm"
            aria-haspopup="dialog"
            aria-disabled={convert.pending || undefined}
            onClick={convert.ask}
          >
            {convert.pending ? "正在转入…" : "转入🐟额"}
          </Button>
        )}
      </div>
      {offer && (
        <p className="mt-2 text-xs">
          转入🐟额：扣除 {offer.feePercent}% 的分发费后到账{" "}
          {fullAmount(offer.credit)} 🐟。
        </p>
      )}
      <p className={offer ? "mt-1 text-xs" : "mt-2 text-xs"}>
        {offer ? (
          <>
            请在 <ResendCountdown to={until} /> 内选择；逾期系统将自动转入🐟额。
          </>
        ) : (
          <>
            请在 <ResendCountdown to={until} /> 内重新发送；逾期本次发放将终止。
          </>
        )}
      </p>
    </Callout>
  );
}

/**
 * Past its one 重新发送: it is not paid. Under it, 验证 LINUX DO Credit 账户
 * (docs/ldc-verify-design.md §6), so the next one gets there.
 */
function NotResent() {
  return (
    <Callout icon={UserRoundX} title="发放失败" className="w-full text-left">
      <p>
        LINUX DO Credit 站未找到你的账户。重新发送仅限被拒后{" "}
        {PAYMENT_RESEND_MINUTES}{" "}
        分钟内一次，现已无法重新发送，本次奖励发放已终止。
      </p>
      <div className="mt-2.5">
        <CreditVerify variant="result" />
      </div>
    </Callout>
  );
}

/**
 * The same in the 社区's mini app: 重新发送 is on 红包站 alone (the user's
 * rule), so it says how to get there in time and copies this 红包's link
 * there (SiteLinkContext).
 */
function NoCreditAccountHere({
  payment,
  amount,
}: {
  payment: PaymentView;
  amount: string;
}) {
  const until = payment.resendUntil ? Date.parse(payment.resendUntil) : 0;
  const open = useBefore(until);
  const SiteLink = useContext(SiteLinkContext);
  if (!open || !SiteLink) return <NotResent />;
  return (
    <Callout
      tone="warning"
      icon={UserRoundX}
      title="未找到你的 LINUX DO Credit 账户"
      className="w-full text-left"
    >
      <p>
        LINUX DO Credit 站未找到你的账户，{fullAmountText(amount)}{" "}
        奖励暂未发放。请先在 credit.linux.do
        注册账户，再到红包站打开这个红包，登录后点“重新发送”；
        {payment.convert
          ? "也可以在红包站点“转入🐟额”。"
          : "重新发送仅限一次。"}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <SiteLink />
        <span className="text-xs">
          剩余 <ResendCountdown to={until} />
          {payment.convert
            ? "，逾期系统将自动转入你在红包站的🐟额"
            : "，逾期本次发放将终止"}
        </span>
      </div>
    </Callout>
  );
}

/**
 * 三方积分 (docs/third-party-points-design.md §9): no account at the
 * issuer. The issuer's own words, the countdown, and one 重新发送.
 */
function NoPointsAccount({
  payment,
  amount,
  points,
  resend,
}: {
  payment: PaymentView;
  amount: string;
  points: ActivityPoints;
  resend: HeldChoice;
}) {
  const detail = usePointsDetail(points.id);
  const until = payment.resendUntil ? Date.parse(payment.resendUntil) : 0;
  const open = useBefore(until);
  const words = detail.data?.system.noRecipient;
  const unit = { unit: points.unit, step: points.step };
  if (!open || !resend.ready)
    return (
      <Callout icon={UserRoundX} title="发放失败" className="w-full text-left">
        {points.host} 未找到你的账户。重新发送仅限被拒后{" "}
        {PAYMENT_RESEND_MINUTES}{" "}
        分钟内一次，现已无法重新发送，本次奖励发放已终止。
      </Callout>
    );
  return (
    <Callout
      tone="warning"
      icon={UserRoundX}
      title={`未找到你在 ${points.host} 的账户`}
      className="w-full text-left"
    >
      <p>
        {amountText(amount, unit)}{" "}
        奖励暂未发放。请先在该网站开设账户，再点“重新发送”；重新发送仅限一次。
      </p>
      {/* The issuer's words are read on their own: a bar while they are,
          then they open in (none written: nothing). */}
      <IssuerWords pending={detail.isPending} className="mt-2">
        {words ? (
          <NoteMarkdown className="text-sm">{words}</NoteMarkdown>
        ) : null}
      </IssuerWords>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <ResendButton resend={resend} />
      </div>
      <p className="mt-2 text-xs">
        请在 <ResendCountdown to={until} /> 内重新发送；逾期本次发放将终止。
      </p>
    </Callout>
  );
}

/**
 * The same in the 社区's mini app: 重新发送 is on 红包站 alone (as for LDC,
 * NoCreditAccountHere), so it says how to get there in time and opens this
 * 红包 there (SiteLinkContext). The issuer's words come with the mini read.
 */
function NoPointsAccountHere({
  payment,
  amount,
  points,
}: {
  payment: PaymentView;
  amount: string;
  points: ActivityPoints;
}) {
  const detail = usePointsDetail(points.id);
  const until = payment.resendUntil ? Date.parse(payment.resendUntil) : 0;
  const open = useBefore(until);
  const SiteLink = useContext(SiteLinkContext);
  const words = detail.data?.system.noRecipient;
  if (!open || !SiteLink)
    return (
      <Callout icon={UserRoundX} title="发放失败" className="w-full text-left">
        {points.host} 未找到你的账户。重新发送仅限被拒后{" "}
        {PAYMENT_RESEND_MINUTES}{" "}
        分钟内一次，现已无法重新发送，本次奖励发放已终止。
      </Callout>
    );
  return (
    <Callout
      tone="warning"
      icon={UserRoundX}
      title={`未找到你在 ${points.host} 的账户`}
      className="w-full text-left"
    >
      <p>
        {amountText(amount, { unit: points.unit, step: points.step })}{" "}
        奖励暂未发放。请先在该网站开设账户，再到红包站打开这个红包，登录后点“重新发送”；重新发送仅限一次。
      </p>
      {words ? (
        <NoteMarkdown className="mt-2 text-sm">{words}</NoteMarkdown>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        <SiteLink />
        <span className="text-xs">
          剩余 <ResendCountdown to={until} />
          ，逾期本次发放将终止
        </span>
      </div>
    </Callout>
  );
}

/** A 三方积分 payout's line under its status (§9): where it went, or why not. */
function PointsPaymentNote({
  payment,
  points,
  resending,
}: {
  payment: PaymentView;
  points: ActivityPoints;
  resending: boolean;
}) {
  const detail = usePointsDetail(points.id);
  const system = { ...points, notAllowed: detail.data?.system.notAllowed };
  if (payment.status === "confirmed")
    return (
      <div className="grid gap-0.5 text-sm text-ink-2">
        <p>
          已存进你在 {points.host} 的账户
          {payment.confirmedAt
            ? `（${clockSeconds(Date.parse(payment.confirmedAt))}）`
            : ""}
          。
        </p>
        <IssuerWords pending={detail.isPending}>
          {detail.data?.system.arrival ? (
            <p>{detail.data.system.arrival}</p>
          ) : null}
        </IssuerWords>
      </div>
    );
  // 不允许 says the issuer's own sentence: a bar until it is read, never
  // the default first and then another.
  if (
    payment.status === "failed" &&
    payment.reason === "not_allowed" &&
    !resending &&
    detail.isPending
  )
    return <IssuerWords pending>{null}</IssuerWords>;
  const text = resending
    ? "正在重新发送，稍等十几秒。"
    : payment.status === "failed"
      ? pointsFailureWords(payment.reason, system)
      : payment.status === "attention"
        ? pointsFailureWords("unknown", system)
        : payment.status === "reconciling"
          ? `${points.host} 刚才没有回复，稍后会查这一笔有没有发出。`
          : `正在发到你在 ${points.host} 的账户。`;
  return text ? <p className="text-sm text-ink-2">{text}</p> : null;
}

/**
 * Words an issuer wrote, read apart from the 红包: a sheen bar in their
 * place while they are read, then they open in (redesign-ui-feedback: no
 * text that arrives late or swaps).
 */
function IssuerWords({
  pending,
  className,
  children,
}: {
  pending: boolean;
  className?: string;
  children: ReactNode;
}) {
  if (pending)
    return (
      <div className={className} aria-hidden="true">
        <Bone className="h-3.5 w-3/4" />
      </div>
    );
  return (
    <Reveal show={children !== null} className={className}>
      {children}
    </Reveal>
  );
}

/**
 * 报名 that is waiting, being drawn or lost: how many signed up for how many
 * prizes (not on a 模糊 红包, whose numbers are its sender's), then the
 * ticket's times and one rule.
 */
function TicketNote({
  activity,
  mine,
  deadlineAt,
  drawNote,
}: {
  activity: HongbaoActivity;
  mine: Extract<Mine, { kind: "registered" }>;
  deadlineAt: number;
  /** A v2 draw's step while it is drawn (useDrawStep). */
  drawNote?: string;
}) {
  const { registered, shares } = activity;
  const line = (text: string) =>
    registered ? (
      <p className="text-sm text-ink tabular-nums">
        {formatCount(registered)} 人报名，{text}
      </p>
    ) : null;
  if (mine.outcome === "waiting")
    return (
      <div className="grid gap-1">
        {line(
          (registered ?? 0) <= shares
            ? `抽 ${formatCount(shares)} 人，现在人人都能中奖`
            : `抽 ${formatCount(shares)} 人`,
        )}
        <p className="text-sm text-ink-2">
          {clockLabel(mine.at)} 报名，最晚 {clockLabel(deadlineAt)}{" "}
          开奖。再次报名不会增加中奖机会。
        </p>
      </div>
    );
  if (mine.outcome === "settling")
    return (
      <p className="text-sm text-ink-2">
        <MorphLabel fit={false}>
          {drawNote ?? "正在抽取中奖名单，结果出来后显示在这里。"}
        </MorphLabel>
      </p>
    );
  if (mine.outcome === "lost")
    return (
      <div className="grid gap-1">
        {line(`${formatCount(Math.min(registered ?? 0, shares))} 人中奖`)}
        <p className="text-sm text-ink-2">
          报名记录留在红包记录的“我参与的”里。
        </p>
      </div>
    );
  return null;
}

/** 代码判定: why a share is not what the code asked (05 §13). */
const judgeNotes = {
  cap: "判定器给的超过了这一份能发的上限，按上限发给你。",
  floor: "判定器给的少于每份至少，按每份至少发给你。",
  last: "这是最后一份，奖池剩下的全部发给你。",
} as const;

/**
 * 奖励附言 in its card. In the 社区's mini app, three lines at most and the
 * rest in a dialog (展开全文); folded, while a card says the payment did not
 * go out, only a button to that dialog. A post's frame is only as tall as
 * the 红包's tallest page (docs/mini-app-design.md §4), and a 附言 runs to
 * 10,000 字.
 */
function AfterClaimNote({
  text,
  folded = false,
}: {
  text: string;
  folded?: boolean;
}) {
  const embedded = useEmbedded();
  const ref = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure again when the 附言 changes.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!embedded || !element) return;
    const measure = () =>
      setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [embedded, text]);
  if (!embedded)
    return <NoteMarkdown className="text-base">{text}</NoteMarkdown>;
  const more = (label: string) => (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={() => setOpen(true)}
      className="justify-self-end text-sm text-gold-ink underline decoration-1.5 underline-offset-4"
    >
      {label}
    </button>
  );
  return (
    <>
      {folded ? (
        more("看红包作者的附言")
      ) : (
        <>
          <div
            ref={ref}
            data-cut={cut || undefined}
            className="hb-after-note grid max-h-[4.5rem] overflow-hidden"
          >
            <NoteMarkdown className="text-base">{text}</NoteMarkdown>
          </div>
          {cut && more("展开全文")}
        </>
      )}
      <WindowDialog
        open={open}
        onClose={() => setOpen(false)}
        labelledBy="after-note-title"
        width="34rem"
      >
        <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
          <h2 id="after-note-title" className="text-lg font-semibold text-ink">
            附言
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭"
            className="-mr-2 shrink-0"
            onClick={() => setOpen(false)}
          >
            <X />
          </Button>
        </header>
        <div className="view-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
          <NoteMarkdown className="text-base">{text}</NoteMarkdown>
        </div>
      </WindowDialog>
    </>
  );
}

/**
 * 我的结果: what only the viewer sees after taking part — the amount in
 * green with a plus, the payment, own titles, 奖励附言.
 */
/**
 * What on this card the 名单, public with its amounts, does not say. Not
 * that nobody else sees it: the 红包's own page is told (page-bridge.ts).
 * One's own 红包 claimed is not paid out: nothing to say of that.
 */
const privateNote = (mine: Mine) =>
  [
    ...(mine.self ? [] : ["公开的名单里不写发放状态"]),
    ...(mine.afterClaimInfo ? ["附言只有领到的人看得到"] : []),
  ].join("，");

/**
 * A 称号 showing at its time, 手气王 as a stamp coming down. In CSS, from a
 * time on the clock: a payment that moves on draws the row again, and this
 * goes on from where it was.
 */
function TitleIn({ title, at }: { title: RosterTitle; at: number }) {
  const [delay] = useState(() => (at - performance.now()) / 1000);
  return (
    <span
      className={title === "highest" ? "hb-title-stamp" : "hb-title-in"}
      style={{ animationDelay: `${delay}s` }}
    >
      <TitleBadge title={title} size="md" />
    </span>
  );
}

export function MyResult({
  activity,
  mine,
  play,
  arriving,
  since,
  delay,
  deadlineAt,
  drawNote,
  ref,
}: {
  activity: HongbaoActivity;
  mine: Mine;
  /** A v2 draw's step while it is drawn (useDrawStep). */
  drawNote?: string;
  /** The gold makes the amount (the opening, or a draw won just now). */
  play: boolean;
  /** The whole result comes with it: what is around the amount fades in. */
  arriving: boolean;
  /** When that began (performance.now()), and D, in seconds after it. */
  since: number;
  delay: number;
  deadlineAt: number;
  ref?: Ref<HTMLDivElement>;
}) {
  const won = mine.kind === "claimed" || mine.outcome === "won";
  const amount = won ? mine.amount : undefined;
  const amountShown = amount
    ? `+${formatDisplayAmount(Math.round(Number(amount) * 100), activity.unit.step).text}`
    : "";
  // Over once it is all there: what shows here later is just there.
  // Kept as the opening it is of: a draw's win after a sign-up is a second.
  const [gathered, setGathered] = useState<number | null>(null);
  useEffect(() => {
    if (!play) return;
    const timer = window.setTimeout(
      () => setGathered(since),
      (delay + 1.5) * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [play, since, delay]);
  const gathering = play && gathered !== since;
  // When their 称号 show (performance.now()): in the opening's time, or as
  // they come with the 名单 after it. Of that opening too: a draw's win is
  // known a render before its own begins.
  const [titlesAt, setTitlesAt] = useState<{ of: number; at: number } | null>(
    null,
  );
  if (play && titlesAt?.of !== since && mine.titles.length > 0)
    setTitlesAt({
      of: since,
      at:
        performance.now() +
        1000 *
          (mine.titles.includes("highest")
            ? secondsLeft(since, delay + openingTimes.crown) +
              openingTimes.stamp
            : secondsLeft(since, delay + openingTimes.titles)),
    });
  const payment = usePaymentNow(mine.payment, activity.id);
  useLineResumed(payment, activity.id);
  // Sent again from here: until it lands, the note says so.
  const [resent, setResent] = useState(false);
  const embedded = useEmbedded();
  const root = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => root.current as HTMLDivElement, []);
  const points = activity.points;
  // The card a confirm was asked from turned into the payment's line
  // meanwhile: focus comes back to the result, not to the page's body.
  const refocus = () => {
    const active = document.activeElement;
    if (!active || active === document.body || active.closest("[inert]"))
      root.current?.focus({ preventScroll: true });
  };
  const resend = useResend({
    activityId: activity.id,
    claimId: mine.claimId,
    account: points
      ? `已在 ${points.host} 开设账户`
      : "已注册 LINUX DO Credit 账户",
    amount: !amount
      ? ""
      : points
        ? amountText(amount, { unit: points.unit, step: points.step })
        : fullAmountText(amount),
    converts: payment?.convert !== undefined,
    onResent: () => setResent(true),
    onGone: refocus,
  });
  const convert = useConvert({
    activityId: activity.id,
    claimId: mine.claimId,
    amount: amount ?? "",
    offer: payment?.convert,
    onGone: refocus,
  });
  const held = payment ? heldForAccount(payment) : false;
  // 正在开奖… turning into 本次未中奖 or an amount, 发放异常 into 结果核对中
  // after a resend: the row and the line under it cross-fade to the new
  // ones and the place eases to their height (05 §11 开奖结果: 页面开着时只淡入
  // 结果). A payment's state counts only where its chip shows (sweep
  // 2026-11-21), by its words: 待发放 and 正在转入🐟额 are both pending.
  const phase = [
    mine.kind === "registered" ? mine.outcome : "claimed",
    amount && payment && !activity.fish && !mine.self
      ? payoutLabel(payment).text
      : "",
    held ? "held" : "",
  ].join(":");
  const status =
    amount && activity.fish ? (
      <FishStored />
    ) : amount && mine.self ? (
      <StatusChip size="md" dot>
        自领
      </StatusChip>
    ) : amount && payment ? (
      <PaymentStatus payment={payment} />
    ) : mine.kind === "registered" && mine.outcome === "waiting" ? (
      <span className="text-sm text-ink-2">
        距开奖 <Countdown to={deadlineAt} />
      </span>
    ) : mine.kind === "registered" && mine.outcome === "lost" ? (
      <span className="text-sm text-ink-2">谢谢参与</span>
    ) : null;
  return (
    <div
      ref={root}
      tabIndex={-1}
      data-hb-part="result"
      data-arriving={
        gathering && arriving ? (amount ? "amount" : "words") : undefined
      }
      style={
        {
          "--hb-arrive-at": `${delay + openingTimes.result}s`,
        } as CSSProperties
      }
      className="mx-auto grid w-full max-w-[36rem] justify-items-center gap-3 px-5 pt-6 text-center outline-none"
    >
      {/* 已报名 → 正在开奖… → 本次未中奖 morph in place; the words give way
          to an amount by a cross-fade, and it counts up (sweep 2026-11-21). */}
      <Swap id={amount ? "amount" : "words"} className="w-full">
        {amount ? (
          // 发放失败: grey, not the green of a share on its way (payout-stop §3).
          <p
            className={`flex items-baseline justify-center gap-2 transition-colors duration-300 ${payment?.status === "failed" ? "text-ink-3" : "text-success"}`}
          >
            <span className="hb-result-amount text-[clamp(2.75rem,12cqw,4.5rem)] leading-none font-semibold tracking-tight">
              {gathering ? (
                <GatheredAmount text={amountShown} delay={delay} />
              ) : (
                amountShown
              )}
            </span>
            <span className="hb-result-unit text-xl font-medium">
              {activity.unit.unit}
              {activity.fish && <FishMark explained />}
            </span>
          </p>
        ) : (
          <p className="text-2xl font-semibold text-ink">
            <MorphLabel fit={false}>
              {mine.kind === "registered" && mine.outcome === "lost"
                ? "本次未中奖"
                : mine.kind === "registered" && mine.outcome === "settling"
                  ? "正在开奖…"
                  : "已报名"}
            </MorphLabel>
          </p>
        )}
      </Swap>

      {/* 代码判定: the code's reply under the amount, and why the amount
          is not what the code asked (05 §13). */}
      {mine.kind === "claimed" && mine.judge && (
        <div className="grid gap-1">
          {/* The judge's last words were about going on: not at the end
              (docs/judge-protocol-additions.md §9). */}
          {mine.judge.atEnd && (
            <p className="text-base text-ink">
              红包结束时按待结算的金额发给你。
            </p>
          )}
          {mine.judge.message && !mine.judge.atEnd && (
            <p className="text-base text-ink">
              <span className="text-ink-3">判定器的回复：</span>
              {mine.judge.message}
            </p>
          )}
          {mine.judge.note && (
            <p className="text-sm text-ink-2">{judgeNotes[mine.judge.note]}</p>
          )}
        </div>
      )}

      <Swap id={phase} className="w-full">
        <div className="flex flex-col items-center gap-3">
          {(status || mine.titles.length > 0) && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {status}
              {/* Titles share the row with the status, arriving last. The
                  口令 used is in the 口令区, what was typed in 我的提交: not
                  again here. */}
              {mine.titles.map((title) =>
                titlesAt === null ? (
                  <TitleBadge key={title} title={title} size="md" />
                ) : (
                  <TitleIn
                    key={`${title}-${titlesAt.of}`}
                    title={title}
                    at={
                      titlesAt.at +
                      // After 手气王's stamp, not under it.
                      (title !== "highest" && mine.titles.includes("highest")
                        ? 200
                        : 0)
                    }
                  />
                ),
              )}
            </div>
          )}

          {/* 自领: where the share is, said to the sender alone
              (docs/self-claim-design.md). */}
          {amount && mine.self ? (
            <p className="text-sm text-ink-2">
              {activity.fish
                ? "这份已退回你的🐟额。"
                : points
                  ? `自领的奖励不发放，仍在你的 ${points.host} 账户中。`
                  : "自领的奖励不发放，金额仍在你的 LDC 商户中。"}
            </p>
          ) : /* A 🐟额红包's share is in 🐟额 already: nothing to follow
              (under 1 🐟 it goes to Credit all at once, balance-design §5). */
          amount && activity.fish ? null : amount && payment && points ? (
            // Still no account: the one 重新发送 while it lasts, then (also
            // once it ended 未发出) why it was not paid.
            held && embedded ? (
              <NoPointsAccountHere
                payment={payment}
                amount={amount}
                points={points}
              />
            ) : held && mine.claimId ? (
              <NoPointsAccount
                payment={payment}
                amount={amount}
                points={points}
                resend={resend}
              />
            ) : (
              <PointsPaymentNote
                payment={payment}
                points={points}
                resending={resent && payment.status !== "confirmed"}
              />
            )
          ) : amount && payment ? (
            // 重新发送 needs this site's session: the mini app leads here.
            held && embedded ? (
              <NoCreditAccountHere payment={payment} amount={amount} />
            ) : held && mine.claimId ? (
              <NoCreditAccount
                payment={payment}
                amount={amount}
                resend={resend}
                convert={convert}
              />
            ) : (
              <>
                {/* Refused again, it went into 🐟额: no longer a resend. */}
                <PaymentNote
                  payment={payment}
                  amount={amount}
                  activityId={activity.id}
                  resending={
                    resent &&
                    payment.status !== "confirmed" &&
                    !payment.conversion
                  }
                />
                {/* Ended for want of an account (docs/ldc-verify-design.md §6). */}
                {payment.status === "failed" &&
                  payment.reason === "recipient" && (
                    <CreditVerify variant="result" />
                  )}
              </>
            )
          ) : (
            mine.kind === "registered" && (
              <TicketNote
                activity={activity}
                mine={mine}
                deadlineAt={deadlineAt}
                drawNote={drawNote}
              />
            )
          )}
        </div>
      </Swap>
      {/* Outside the cards it is asked from: it outlives them (useResend). */}
      {amount && payment && mine.claimId && !embedded && resend.dialog}
      {amount && payment && mine.claimId && !embedded && convert.dialog}

      {mine.afterClaimInfo && embedded && held ? (
        <AfterClaimNote text={mine.afterClaimInfo} folded />
      ) : mine.afterClaimInfo ? (
        <Squircle radius={16}>
          <div className="hb-note-card grid w-full gap-1.5 px-4 py-3 text-left">
            <p className="text-xs font-medium text-gold-ink">附言</p>
            <AfterClaimNote text={mine.afterClaimInfo} />
            <p className="flex items-center justify-end gap-1.5 text-xs text-ink-3">
              来自
              <Avatar
                name={activity.author.displayName}
                src={activity.author.avatarUrl}
                size={18}
              />
              <PersonName
                name={activity.author.displayName}
                username={activity.author.username}
                avatarUrl={activity.author.avatarUrl}
              />
            </p>
          </div>
        </Squircle>
      ) : null}

      {won && privateNote(mine) && (
        <p className="flex items-center gap-1.5 text-xs text-ink-3">
          <Lock className="size-3.5" aria-hidden="true" />
          {privateNote(mine)}
        </p>
      )}
    </div>
  );
}
