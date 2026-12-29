import {
  BALANCE_LIMITS,
  type BalanceCheckout,
  type BalanceTransfer,
  type BalanceTransferDetail,
  type BalanceTransferParty,
  type BalanceTransferRef,
  type CheckoutBlock,
  type CreateCheckoutInput,
  type CreateTransferInput,
  checkoutReceipts,
  formatCount,
  type TransferDestination,
} from "@hb/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronRight, Coffee, Package, Store, Wallet } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityRequestError, refused } from "../../lib/activities";
import {
  type BalancePage,
  goToCashier,
  useCheckoutActions,
  useRecentRecipients,
  useRecipient,
  useTransfer,
  useTransferActions,
  writeFailureText,
} from "../../lib/balance";
import { cn } from "../../lib/cn";
import { goldWhenSeen } from "../../lib/gold";
import { onLinkClick } from "../../lib/link-click";
import { clockLabel, clockSeconds, fullTime } from "../../lib/roster-time";
import type { SessionUser } from "../../lib/session";
import { inputAmount, typedAmount } from "../../lib/units";
import { MoneyRow, RowIcon } from "../page/money-row";
import { ListSkeleton, ResultError } from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { MoreLink } from "../ui/button-link";
import { CopyButton } from "../ui/copy-button";
import { ChoiceCards, Field, TextInput } from "../ui/field";
import { Fish, fishText } from "../ui/fish";
import { MorphLabel } from "../ui/morph-label";
import { PersonLine } from "../ui/person-line";
import { Reveal, Swap } from "../ui/reveal";
import { StatusChip } from "../ui/status-chip";
import { useSettled } from "../views/admin/admin-frame";
import { AvailableLine } from "./available-line";
import { DoneDisc } from "./order-mark";
import { Handle, Parts } from "./parts";
import { PlusBadge } from "./plus";
import { ReturnDialog } from "./return-dialog";
import {
  checkoutState,
  typedMinor,
  waitNote,
  withdrawalWaitText,
} from "./states";

// 转账 (docs/balance-design.md §16): from 🐟额 to someone who has been
// here, to their 🐟额 at once or to their Credit account (a 转出 to them);
// or through 对方的收银台, paid at Credit 站 into their LDC 商户.

export const transferStatusText = {
  sent: "已发放",
  sending: "发放中",
  not_sent: "发放失败",
} as const;
const transferStatusTone = {
  sent: "success",
  sending: "warning",
  not_sent: "neutral",
} as const;

/** Why a 转账 to a Credit account was turned down, in the sender's words. */
const notSentText = {
  recipient:
    "Credit 站里找不到对方的账户：对方要先用同一个 LINUX DO 账号登录一次 Credit 站。",
  self_payment: "这个 Credit 账户是本站发 LDC 用的账户，不能发给它。",
  configuration: "本站在 Credit 站的设置出了问题，请稍后再试。",
  validation: "Credit 站没有接受这个数量，换个数量再试。",
} as const;

const checkoutBlockText: Record<CheckoutBlock, string> = {
  no_merchant: "对方还没有配置 LDC 商户",
  unverified: "对方的商户凭证未通过",
};

/**
 * What the recipient's 商户 keeps of an amount at each Credit 站 level
 * (it takes its 流转费 from them); only the rates while nothing is typed.
 */
export function CheckoutReceipts({ minor }: { minor: number | null }) {
  const valid = minor !== null && minor > 0;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
      {checkoutReceipts(valid ? minor : 0).map((item, index, all) => (
        <span key={item.level}>
          Level {item.level}（{item.percent}%）
          {valid && fishText(item.receivedMinor)}
          {valid && index === all.length - 1 && " LDC"}
        </span>
      ))}
    </span>
  );
}

/**
 * A 转账 to 对方的收银台 in its payer's 明细: it opens its own page. Said
 * beside its time, where nothing cuts it short, that it is LDC of theirs
 * and never 🐟额's.
 */
export function CheckoutRow({ checkout }: { checkout: BalanceCheckout }) {
  const navigate = useNavigate();
  const { counterpart } = checkout;
  return (
    <MoneyRow
      lead={<PartyAvatar party={counterpart} />}
      title="付到收银台"
      line={<PartyLine party={counterpart} note={checkout.remark} />}
      at={checkout.createdAt}
      when={<Parts of={[clockLabel(checkout.createdAt), "不经过🐟额"]} />}
      amount={`−${fishText(checkout.amountMinor)} LDC`}
      amountTone={checkout.status === "paid" ? "ink" : "quiet"}
      status={checkoutState(checkout)}
      href={`/balance/pay/${checkout.id}`}
      onGo={() =>
        void navigate({
          to: "/balance/pay/$checkoutId",
          params: { checkoutId: checkout.id },
        })
      }
    />
  );
}

function PartyAvatar({ party }: { party: BalanceTransferParty }) {
  return <Avatar name={party.displayName} src={party.avatarUrl} size={36} />;
}

/** Who it was with, then the 备注 or what was bought. */
function PartyLine({
  party,
  note,
}: {
  party: BalanceTransferParty;
  note?: string | null;
}) {
  return (
    <>
      <Handle username={party.username} />
      {note && ` · ${note}`}
    </>
  );
}

/**
 * What a 转账 was, before who it was with: the list and the detail's title
 * say it the same way. A 打赏 or an 额度包 is known by its own record
 * (`purpose`), not by a 备注 anyone can write. A 退回 says 转账 with it:
 * 退回 alone is a 红包's money coming back (records.tsx).
 */
function transferTitle(transfer: BalanceTransfer) {
  const out = transfer.direction === "out";
  if (transfer.returnOf) return out ? "退回转账" : "收到退回的转账";
  if (transfer.purpose === "tip") return out ? "打赏" : "收到打赏";
  if (transfer.purpose === "share_pack") return out ? "买额度包" : "卖出额度包";
  if (!out) return "收到转账";
  return transfer.destination === "credit" ? "转账到 Credit 账户" : "转账";
}

/** How much an 额度包 was: beside its name, or under it in a narrow row. */
const packShares = (transfer: BalanceTransfer) =>
  `${formatCount(transfer.shares ?? 0)} 份`;

/** A 转账 in 明细: a row opens it. */
export function TransferRow({
  transfer,
  onOpen,
}: {
  transfer: BalanceTransfer;
  onOpen: (id: string) => void;
}) {
  const out = transfer.direction === "out";
  const { counterpart } = transfer;
  return (
    <MoneyRow
      lead={
        transfer.purpose === "tip" ? (
          <RowIcon icon={Coffee} />
        ) : transfer.purpose === "share_pack" ? (
          <RowIcon icon={Package} />
        ) : (
          <PartyAvatar party={counterpart} />
        )
      }
      title={
        out && transfer.destination === "credit" ? (
          // Where it went is what tells it: on to a second line in a narrow
          // row, never cut short.
          <span className="whitespace-normal">
            转账到 <span className="inline-block">Credit 账户</span>
          </span>
        ) : (
          transferTitle(transfer)
        )
      }
      line={
        transfer.purpose === "tip" ? (
          <PartyLine party={counterpart} />
        ) : transfer.purpose === "share_pack" ? (
          // Bought from the site: whose account it went to says nothing.
          out ? (
            packShares(transfer)
          ) : (
            <PartyLine party={counterpart} note={packShares(transfer)} />
          )
        ) : (
          <PartyLine party={counterpart} note={transfer.remark} />
        )
      }
      at={transfer.createdAt}
      when={
        <Parts
          of={[
            clockLabel(transfer.createdAt),
            waitNote(transfer.withdrawal),
            transfer.apiKeyName && `密钥「${transfer.apiKeyName}」`,
          ]}
        />
      }
      amount={
        <Fish
          minor={out ? -transfer.amountMinor : transfer.amountMinor}
          signed
        />
      }
      amountTone={transfer.status === "sent" ? "ink" : "quiet"}
      status={
        transfer.destination === "credit"
          ? {
              text: transferStatusText[transfer.status],
              tone: transferStatusTone[transfer.status],
            }
          : null
      }
      onOpen={() => onOpen(transfer.id)}
    />
  );
}

/**
 * The request whose outcome is unknown, per dialog and person: kept past
 * the dialog's close and the 🐟额 page left and come back to (not a
 * reload), until a definite answer.
 */
const unsureRequests = new Map<
  string,
  { ask: string; input: { requestId: string } }
>();

/**
 * useOnceRequest (lib/balance.ts) for the 🐟额 page's dialogs (转账,
 * 对方的收银台, 转入, 转出, 补加/扣回), with the request kept outside the
 * dialog: closing it after a lost answer, a network error or a 5xx no
 * longer forgets it, so the same ask, opened again, goes as the very same
 * request and cannot move 🐟 twice. A new id only after a definite answer,
 * or once the ask changes. `kept` is that request, to put its ask back in
 * the form (sweep 2026-11-21 E1, the gap left at close).
 */
export function useKeptOnceRequest<I extends { requestId: string }>(
  dialog: string,
  userId: string,
) {
  const key = `${dialog}:${userId}`;
  return useMemo(
    () => ({
      input<A extends Partial<Omit<I, "requestId">>>(
        ask: A,
        rest: Omit<I, "requestId" | keyof A>,
      ): I {
        const json = JSON.stringify(ask);
        const pending = unsureRequests.get(key);
        if (pending?.ask === json) return pending.input as I;
        const input = {
          ...rest,
          ...ask,
          requestId: crypto.randomUUID(),
        } as unknown as I;
        unsureRequests.set(key, { ask: json, input });
        return input;
      },
      /** Whether `ask` went and how it ended is not known yet. */
      unsure: (ask: object) =>
        unsureRequests.get(key)?.ask === JSON.stringify(ask),
      /** Done, or turned down: the next ask is a new request. */
      settle(failure?: unknown) {
        if (failure === undefined || refused(failure))
          unsureRequests.delete(key);
      },
      kept: () => unsureRequests.get(key)?.input as I | undefined,
    }),
    [key],
  );
}

/** No answer, or 500 and up: whether it went is not known. */
const transferUnsureText =
  "没有收到结果，这笔可能已经转给对方了。再点一次“确认转账”就知道结果，不会重复转。";
/** The same on the form, whose button is 转账: 确认转账 comes after it. */
const transferUnsureFormText =
  "没有收到结果，这笔可能已经转给对方了。点“转账”再确认一次就知道结果，不会重复转。";
const checkoutUnsureText =
  "没有收到结果，这笔付款可能已经下单。再点一次“去 Credit 站确认”，会接着用这一笔，不会重复下单。";

const creditBlockText = {
  WITHDRAW_DISABLED: "转出暂停中",
  TRANSFER_CREDIT_UNAVAILABLE: "现在发不了 Credit",
} as const;

/** What 转账 opens with, where it is opened for someone in particular. */
export type TransferPrefill = {
  username: string;
  destination?: TransferDestination;
  amount?: string;
  remark?: string;
};

/**
 * 转账: who (by username, found among those who have been here), how it is
 * paid, where to, how much and a remark. From 🐟额, a confirmation on top,
 * since it cannot be taken back; done, it says so and offers another.
 * Through 对方的收银台, straight to Credit 站, where it is confirmed.
 */
export function TransferDialog({
  open,
  onClose,
  user,
  settings,
  availableMinor,
  prefill,
}: {
  open: boolean;
  onClose: () => void;
  user: SessionUser;
  settings: BalancePage["settings"];
  availableMinor: number;
  /** Only the first form's: 再转一笔 and the next opening are blank. */
  prefill?: TransferPrefill;
}) {
  const ids = { name: useId(), amount: useId(), remark: useId() };
  const transferOnce = useKeptOnceRequest<CreateTransferInput>(
    "transfer",
    user.id,
  );
  const checkoutOnce = useKeptOnceRequest<CreateCheckoutInput>(
    "checkout",
    user.id,
  );
  // A blank form, or the ask whose outcome is unknown as it was (a 转账
  // first: that one moves 🐟), so the same press is the same request.
  const keptForm = (given?: TransferPrefill) => {
    const transfer = transferOnce.kept();
    const checkout = checkoutOnce.kept();
    const kept = transfer ?? checkout;
    const from = kept ? undefined : given;
    return {
      username: kept?.toUsername ?? from?.username ?? "",
      source: transfer || !checkout ? "balance" : "checkout",
      destination: transfer?.destination ?? from?.destination ?? "balance",
      typed: kept?.amount ?? from?.amount ?? "",
      remark: kept?.remark ?? from?.remark ?? "",
    } as const;
  };
  const [start] = useState(() => keptForm(prefill));
  const [username, setUsername] = useState(start.username);
  const [source, setSource] = useState<"balance" | "checkout">(start.source);
  const [destination, setDestination] = useState<TransferDestination>(
    start.destination,
  );
  const [typed, setTyped] = useState(start.typed);
  const [remark, setRemark] = useState(start.remark);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<BalanceTransfer | null>(null);
  // The 已转给 line, focused once the confirmation has gone (below).
  const result = useRef<HTMLParagraphElement>(null);
  // 到账 there and then: gold off its ✓, once the confirmation over it has
  // gone. One sent on to Credit 站 is only on its way: neither.
  const mark = useRef<HTMLSpanElement>(null);
  const arrived = done?.destination === "balance" && done.status === "sent";
  useEffect(() => {
    if (!arrived) return;
    return goldWhenSeen(() => mark.current, { delay: 300 });
  }, [arrived]);
  // Looked up once typing pauses (0.3 s), not on every key.
  const settledName = useSettled(username);
  const preview = useRecipient(user.id, settledName);
  const { create } = useTransferActions(user.id);
  const checkoutActions = useCheckoutActions(user.id);
  const name = username.trim().replace(/^@/, "");
  const known = name.length > 0 ? preview.data : undefined;
  const shown = known?.user && !known.self ? known.user : null;
  // What is shown can still be an earlier name's (typing, or its read on
  // the way): 转账 waits until it is the name in the box.
  const recipient =
    settledName === username && !preview.isPlaceholderData ? shown : null;
  const creditBlock =
    settings.transferToCreditBlock === "WITHDRAW_DISABLED" ||
    settings.transferToCreditBlock === "TRANSFER_CREDIT_UNAVAILABLE"
      ? creditBlockText[settings.transferToCreditBlock]
      : known?.owner
        ? "站长的 Credit 账户收不了本站发出的 LDC"
        : null;
  // Once the recipient is found: whether their 收银台 can take it.
  const checkoutBlock = shown ? (known?.checkoutBlock ?? null) : null;
  // Credit chosen, then no longer possible: back to 🐟额.
  useEffect(() => {
    if (destination === "credit" && creditBlock) setDestination("balance");
  }, [destination, creditBlock]);
  useEffect(() => {
    if (source === "checkout" && checkoutBlock) setSource("balance");
  }, [source, checkoutBlock]);
  const checkout = source === "checkout";
  const credit = !checkout && destination === "credit";
  const minor = typedMinor(typed);
  // What is asked for, as it is sent (each way has its own request).
  const amount = typedAmount(typed);
  const note = remark.trim() || undefined;
  const transferAsk = recipient && {
    toUserId: recipient.userId,
    toUsername: recipient.username,
    destination,
    amount,
    remark: note,
  };
  const checkoutAsk = recipient && {
    toUserId: recipient.userId,
    toUsername: recipient.username,
    amount,
    remark: note,
  };
  // The ask whose outcome is unknown goes again as it was: the server looks
  // its id up before it checks 可用, so 可用 read since (lower, if it went
  // through) must not hold it back (sweep 2026-11-21 E1).
  const retrying = checkout
    ? checkoutAsk !== null && checkoutOnce.unsure(checkoutAsk)
    : transferAsk !== null && transferOnce.unsure(transferAsk);
  const bound =
    minor === null || minor <= 0 || retrying
      ? null
      : checkout
        ? minor < BALANCE_LIMITS.topupMinMinor
          ? `一笔至少 ${fishText(BALANCE_LIMITS.topupMinMinor)} LDC。`
          : minor > BALANCE_LIMITS.topupMaxMinor
            ? `一笔最多 ${fishText(BALANCE_LIMITS.topupMaxMinor)} LDC。`
            : null
        : minor > availableMinor
          ? availableMinor > 0
            ? `可用只有 ${fishText(availableMinor)} 🐟。`
            : "现在没有可以转的🐟。"
          : credit && minor < BALANCE_LIMITS.withdrawMinMinor
            ? `发到 Credit 至少 ${fishText(BALANCE_LIMITS.withdrawMinMinor)} 🐟。`
            : credit && minor > settings.withdrawMaxMinor
              ? `发到 Credit 单笔不超过 ${fishText(settings.withdrawMaxMinor)} 🐟。`
              : null;
  // What 全部 (or the most one may be) puts in the box, if any of it goes.
  const most = Math.min(
    availableMinor,
    credit ? settings.withdrawMaxMinor : availableMinor,
  );
  const fillable = most >= (credit ? BALANCE_LIMITS.withdrawMinMinor : 1);
  const remarkTooLong =
    Array.from(remark.trim()).length > BALANCE_LIMITS.transferRemarkMax;
  const ready =
    recipient !== null &&
    minor !== null &&
    minor > 0 &&
    bound === null &&
    !remarkTooLong;
  const busy = create.isPending || checkoutActions.create.isPending;
  const amountText = minor === null ? "" : fishText(minor);
  // Closed, or 再转一笔: a blank form, unless an ask's outcome is unknown,
  // which comes back as it was and goes as the same request, never a
  // second one (sweep 2026-11-21 E1).
  const reset = () => {
    const form = keptForm();
    setUsername(form.username);
    setSource(form.source);
    setDestination(form.destination);
    setTyped(form.typed);
    setRemark(form.remark);
    setConfirming(false);
    setError(null);
    setDone(null);
  };
  // The ask on screen is the one whose outcome is unknown: said again
  // (opened again, or back from the confirmation), until it is sent.
  const unsureNote =
    !retrying || busy
      ? null
      : checkout
        ? checkoutUnsureText
        : transferUnsureText;
  const send = async () => {
    if (!ready || busy || !transferAsk) return;
    setError(null);
    try {
      const { transfer } = await create.mutateAsync(
        transferOnce.input(transferAsk, {}),
      );
      transferOnce.settle();
      setConfirming(false);
      setDone(transfer);
    } catch (failure) {
      // Turned down: a new request next time. No answer, or 500 and up:
      // the same one, so pressing again cannot send it twice (sweep
      // 2026-11-21 E1).
      transferOnce.settle(failure);
      setError(writeFailureText(failure, transferUnsureText));
    }
  };
  // 对方的收银台: the order is made here, then Credit 站 takes over. The
  // same order again after no answer: Credit 站 opens it once more.
  const payAtCheckout = async () => {
    if (!ready || busy || !checkoutAsk) return;
    setError(null);
    try {
      const { cashierUrl } = await checkoutActions.create.mutateAsync(
        checkoutOnce.input(checkoutAsk, {}),
      );
      // Made, but no cashier yet: pressing again asks for this order's.
      if (cashierUrl) goToCashier(cashierUrl);
      else setError("Credit 站暂时没有回应，请稍后再试。");
    } catch (failure) {
      checkoutOnce.settle(failure);
      setError(writeFailureText(failure, checkoutUnsureText));
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={reset}
      busy={busy}
      title={
        <span className="inline-flex items-center gap-2">
          转账
          <PlusBadge />
        </span>
      }
      text="收款人要来过本站。"
      error={
        confirming
          ? null
          : checkout
            ? (error ?? unsureNote)
            : unsureNote && transferUnsureFormText
      }
      actions={
        done ? (
          <>
            <Button onClick={onClose}>关闭</Button>
            <Button variant="primary" onClick={reset}>
              再转一笔
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>返回</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (!ready) return;
                if (checkout) void payAtCheckout();
                else setConfirming(true);
              }}
              aria-disabled={!ready || busy || undefined}
              data-disabled={!ready || undefined}
            >
              <MorphLabel>
                {checkout ? (busy ? "正在打开…" : "去 Credit 站确认") : "转账"}
              </MorphLabel>
            </Button>
          </>
        )
      }
    >
      <Swap id={done ? "done" : "form"}>
        {done ? (
          // Put in with its words, a status line is often not read out:
          // focus comes here instead, which reads it (sweep 2026-11-21 I8).
          <div className="flex items-center gap-3">
            {arrived && <DoneDisc ref={mark} />}
            <p
              ref={result}
              tabIndex={-1}
              className="min-w-0 text-sm text-ink outline-none"
            >
              {done.destination === "credit"
                ? `已提交，正在发到 @${done.counterpart.username} 的 Credit 账户。`
                : `已转给 @${done.counterpart.username} ${fishText(done.amountMinor)} 🐟。`}
            </p>
          </div>
        ) : (
          <div className="grid gap-4">
            <Field label="收款人" htmlFor={ids.name}>
              <TextInput
                id={ids.name}
                value={username}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                prefix="@"
                placeholder="LINUX DO 用户名"
                onChange={(event) =>
                  // The @ is already there: a pasted “@name” keeps just one.
                  setUsername(event.target.value.replace(/^\s*@+/, ""))
                }
              />
              <RecipientLine
                user={user}
                known={known}
                onPick={(picked) => {
                  setUsername(picked);
                  // The one pressed goes away: on to what is asked next.
                  document.getElementById(ids.amount)?.focus();
                }}
              />
            </Field>
            <Field label="从哪付">
              <ChoiceCards
                label="从哪付"
                beside
                value={source}
                onChange={setSource}
                options={[
                  {
                    value: "balance",
                    title: "🐟额",
                    description: "当场从可用里扣",
                    icon: Wallet,
                  },
                  {
                    value: "checkout",
                    title: "对方的收银台",
                    description: checkoutBlock
                      ? checkoutBlockText[checkoutBlock]
                      : "在 Credit 站付 LDC",
                    icon: Store,
                    disabled: checkoutBlock !== null,
                  },
                ]}
              />
            </Field>
            <Reveal show={!checkout}>
              <div className="grid gap-2">
                <Field label="到哪">
                  <ChoiceCards
                    label="到哪"
                    beside
                    value={destination}
                    onChange={setDestination}
                    options={[
                      {
                        value: "balance",
                        title: "对方的🐟额",
                        description: "当场到账，不收费",
                      },
                      {
                        value: "credit",
                        title: "对方的 Credit 账户",
                        description: "排队发放，可能收费",
                        disabled: creditBlock !== null,
                      },
                    ]}
                  />
                </Field>
                <Reveal show={creditBlock !== null}>
                  <p className="text-xs text-ink-3">
                    不能发到 Credit：{creditBlock}
                  </p>
                </Reveal>
              </div>
            </Reveal>
            <Field
              label={
                <MorphLabel align="start">
                  {checkout ? "付多少" : "数量"}
                </MorphLabel>
              }
              htmlFor={ids.amount}
            >
              <TextInput
                id={ids.amount}
                inputMode="decimal"
                suffix={<MorphLabel>{checkout ? "LDC" : "🐟"}</MorphLabel>}
                value={typed}
                placeholder="0.00"
                onChange={(event) => setTyped(event.target.value)}
              />
              <Swap
                id={checkout ? "checkout" : "balance"}
                place={checkout ? 1 : 0}
              >
                {checkout ? (
                  <div className="grid gap-1 text-xs text-ink-3">
                    <p>
                      对方实收要扣掉 Credit 站的流转费，费率看对方在 Credit
                      站的等级：
                    </p>
                    <CheckoutReceipts minor={minor} />
                    <p>本站看不到对方的等级，付之前先和对方确认好。</p>
                    <p>
                      在 Credit 站收银台确认，要登录 Credit
                      站并输入安全密码。本站不另外收费。
                    </p>
                  </div>
                ) : (
                  <AvailableLine
                    availableMinor={availableMinor}
                    most={fillable ? most : null}
                    onFill={setTyped}
                  >
                    可用 {fishText(availableMinor)} 🐟
                    {credit &&
                      `，一笔最多 ${fishText(settings.withdrawMaxMinor)} 🐟`}
                  </AvailableLine>
                )}
              </Swap>
              <Reveal show={credit}>
                <p className="text-xs text-ink-3">
                  对方要先登录过一次 Credit 站，发放时 Credit
                  站可能收分发费。本站每天能发出的 LDC
                  有上限，当天发完了就顺延到第二天。
                </p>
              </Reveal>
              <Reveal show={bound !== null}>
                <p className="text-xs text-danger">{bound}</p>
              </Reveal>
            </Field>
            <Field label="备注" htmlFor={ids.remark}>
              <TextInput
                id={ids.remark}
                value={remark}
                placeholder="选填，对方看得到"
                onChange={(event) => setRemark(event.target.value)}
              />
              <Reveal show={remarkTooLong}>
                <p className="text-xs text-danger">
                  备注最多 {BALANCE_LIMITS.transferRemarkMax} 个字
                </p>
              </Reveal>
            </Field>
          </div>
        )}
      </Swap>
      {/* Stacked over the form: it cannot be taken back. */}
      <ConfirmDialog
        open={confirming}
        onClose={() => {
          setConfirming(false);
          setError(null);
        }}
        // Sent: focus came back to the button it was opened from, which
        // now says 再转一笔 (Enter would clear the form). It goes on to
        // the 已转给 line, read out as it lands; only there once sent.
        onClosed={() => result.current?.focus()}
        busy={busy}
        title={
          credit
            ? `转给 @${recipient?.username ?? name} ${amountText} 🐟，发到对方的 Credit 账户？`
            : `转给 @${recipient?.username ?? name} ${amountText} 🐟？`
        }
        text="转出去不能撤回。"
        error={error ?? unsureNote}
        actions={
          <>
            <Button
              onClick={() => {
                setConfirming(false);
                setError(null);
              }}
              aria-disabled={busy || undefined}
            >
              返回
            </Button>
            <Button
              variant="primary"
              onClick={() => void send()}
              aria-disabled={busy || undefined}
            >
              {busy ? "正在转账…" : "确认转账"}
            </Button>
          </>
        }
      />
    </ConfirmDialog>
  );
}

/** Leaves room for two more beside it on a phone (最近转过). */
const shortName = (person: { username: string }) => person.username.length <= 7;

/**
 * Under 收款人: who the name is, once found. Until then, whom one paid
 * lately, on the same line: a press puts the name in the box, and it is
 * looked up as if typed.
 */
function RecipientLine({
  user,
  known,
  onPick,
}: {
  user: SessionUser;
  known: ReturnType<typeof useRecipient>["data"];
  onPick: (username: string) => void;
}) {
  const recent = useRecentRecipients(user.id);
  return (
    <Reveal show={known !== undefined || recent.length > 0}>
      <Swap id={known ? "known" : "recent"}>
        {known?.self ? (
          <p className="text-xs leading-5 text-danger">不能转给自己</p>
        ) : known?.user ? (
          <PersonLine person={known.user}>
            <span className="text-xs text-ink-3 tabular-nums">
              数字 ID {known.user.userId}
            </span>
          </PersonLine>
        ) : known ? (
          <p className="text-xs leading-5 text-ink-3">
            这个人还没来过本站，来过才能收🐟。
          </p>
        ) : (
          <div className="flex h-5 items-center gap-1">
            <span className="shrink-0 text-xs text-ink-3">最近转过</span>
            {recent.map((person) => (
              // As tall to press as a small button, and cut short before
              // it widens the line; a short name gives none of its own
              // while there is a long one to cut.
              <button
                key={person.userId}
                type="button"
                className={cn(
                  "-my-1.5 flex min-w-0 items-center gap-1.5 px-1 py-1.5 text-sm text-accent-ink hover:underline",
                  shortName(person) && !recent.every(shortName) && "shrink-0",
                )}
                aria-label={`填上 @${person.username}`}
                onClick={() => onPick(person.username)}
              >
                <Avatar
                  name={person.displayName}
                  src={person.avatarUrl}
                  size={20}
                />
                <span className="truncate">@{person.username}</span>
              </button>
            ))}
          </div>
        )}
      </Swap>
    </Reveal>
  );
}

/**
 * One 转账 opened from 明细: everything about it, and how it is going. A
 * 打赏 has its 留言, and the way to 我的打赏 where it is with the others.
 * One received can be sent back from here (退回), by anyone.
 */
export function TransferDetailDialog({
  user,
  id,
  onClose,
  onOpen,
  returnFrom,
  back,
  onTransfer,
}: {
  user: SessionUser;
  id: string | null;
  onClose: () => void;
  /** To the 转账 this one returns, or a 退回 of it: here, in its place. */
  onOpen: (id: string) => void;
  /**
   * One's 可用, what a 退回 comes out of, and whether 转账 is on. Not given
   * over a key's own list, which has none received.
   */
  returnFrom?: { availableMinor: number; enabled: boolean };
  /** `none` where the address opens it (see WindowDialog). */
  back?: "layer" | "none";
  /**
   * Those who may 转账 now: opens it for the other person, once this has
   * closed. Not given over a key's own list, dialogs deep already.
   */
  onTransfer?: (prefill: TransferPrefill) => void;
}) {
  const router = useRouter();
  const kept = useRef<string | null>(null);
  const next = useRef<TransferPrefill | null>(null);
  if (id) kept.current = id;
  const query = useTransfer(user.id, kept.current);
  // From one to the other of a 退回 and its 转账: the one left stays until
  // the other is read, rather than an empty dialog in between.
  const last = useRef<BalanceTransferDetail | undefined>(undefined);
  const transfer =
    query.data?.transfer ?? (query.isError ? undefined : last.current);
  last.current = transfer;
  /** The one 退回 is open for: never another that Back or Forward shows. */
  const [returning, setReturning] = useState<string | null>(null);
  const closing = useRef<HTMLButtonElement>(null);
  // The link pressed goes with what it was in: focus on to the dialog,
  // which reads out what it is now.
  const shownId = transfer?.id;
  const focusedId = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = focusedId.current;
    focusedId.current = shownId;
    if (before && shownId && before !== shownId)
      closing.current
        ?.closest<HTMLElement>('[role="dialog"]')
        ?.focus({ preventScroll: true });
  }, [shownId]);
  // Only a 404 says it is not there. Any other failure is a read that
  // failed: with nothing shown, 重试; a failed poll (every 3 s while
  // 发放中) keeps what is shown (sweep 2026-11-21 E8).
  const missing =
    query.error instanceof ActivityRequestError && query.error.status === 404;
  const failed = !transfer && !missing && query.isError && !query.isFetching;
  const tips =
    transfer?.purpose === "tip"
      ? `/tips?${transfer.direction === "out" ? "tab=out&" : ""}range=all&method=balance#records`
      : null;
  const again = transfer && onTransfer ? againPrefill(transfer) : null;
  const retry = transfer?.status === "not_sent" && again?.amount !== undefined;
  return (
    <ConfirmDialog
      open={id !== null}
      onClose={onClose}
      back={back}
      onClosed={() => {
        kept.current = null;
        last.current = undefined;
        setReturning(null);
        const prefill = next.current;
        next.current = null;
        if (prefill) onTransfer?.(prefill);
      }}
      title={
        !transfer
          ? "转账"
          : transfer.purpose === "share_pack"
            ? `${transferTitle(transfer)} ${packShares(transfer)}`
            : transferTitle(transfer)
      }
      text={
        transfer ? (
          <span title={fullTime(transfer.createdAt)}>
            {clockSeconds(transfer.createdAt)}
          </span>
        ) : missing ? (
          "没有找到这笔转账。"
        ) : failed ? (
          ""
        ) : (
          "正在读取…"
        )
      }
      actions={
        <>
          {tips && (
            <MoreLink
              href={tips}
              onGo={() => void router.navigate({ href: tips })}
              className="mr-auto -ml-2.5 self-center"
            >
              我的打赏
            </MoreLink>
          )}
          <Button ref={closing} onClick={onClose}>
            关闭
          </Button>
          {again && (
            <Button
              variant={retry ? "primary" : "secondary"}
              onClick={() => {
                next.current = again;
                onClose();
              }}
            >
              {retry ? "再转一次" : "转给对方"}
            </Button>
          )}
          {returnFrom?.enabled && transfer && transfer.returnableMinor > 0 && (
            <Button onClick={() => setReturning(transfer.id)}>退回</Button>
          )}
        </>
      }
    >
      {!missing && (
        <Swap id={transfer ? transfer.id : failed ? "failed" : "wait"}>
          {transfer ? (
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
              {transferLines(transfer, onOpen).map((line) => (
                <div key={line.label} className="contents">
                  <dt className="text-ink-3">{line.label}</dt>
                  <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">
                    {line.value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : failed ? (
            <ResultError onRetry={() => void query.refetch()} />
          ) : (
            <ListSkeleton rows={2} />
          )}
        </Swap>
      )}
      {/* Whatever 转账's switch says: turned off while it is open, it stays
          to say why this one was refused. */}
      {returnFrom && transfer?.direction === "in" && (
        <ReturnDialog
          key={transfer.id}
          open={returning === transfer.id}
          onClose={() => setReturning(null)}
          // Nothing is left to 退回, and the button that opened it is gone.
          onClosed={() => {
            if (document.activeElement === document.body)
              closing.current?.focus();
          }}
          user={user}
          transfer={transfer}
          availableMinor={returnFrom.availableMinor}
        />
      )}
    </ConfirmDialog>
  );
}

/** The other one of a 退回 and its 转账, in words of its own. */
function TransferLink({
  id,
  onOpen,
  children,
  end,
}: {
  id: string;
  onOpen: (id: string) => void;
  children: ReactNode;
  /** Its last words: the arrow never goes on to a line without them. */
  end: string;
}) {
  return (
    <a
      href={`/balance?transfer=${encodeURIComponent(id)}`}
      onClick={(event) => onLinkClick(event, () => onOpen(id))}
      className="-my-1 py-1 text-accent-ink tabular-nums hover:underline"
    >
      {children}{" "}
      <span className="whitespace-nowrap">
        {end}
        <ChevronRight
          aria-hidden="true"
          className="ml-0.5 inline size-3.5 align-[-0.125em]"
        />
      </span>
    </a>
  );
}

/** What came back of one: each 退回, and how much in all when several. */
function ReturnedLines({
  returned,
  spent,
  onOpen,
}: {
  returned: { totalMinor: number; items: BalanceTransferRef[] };
  /** In as many parts as it may be, with some left: why there is no 退回. */
  spent: boolean;
  onOpen: (id: string) => void;
}) {
  const { items, totalMinor } = returned;
  return (
    <span className="grid justify-items-start gap-1">
      {items.length > 1 && (
        <span className="tabular-nums">
          一共 {fishText(totalMinor)} 🐟，分 {items.length} 次
        </span>
      )}
      {items.map((item) => (
        <TransferLink
          key={item.id}
          id={item.id}
          onOpen={onOpen}
          end={clockLabel(item.createdAt)}
        >
          {fishText(item.amountMinor)} 🐟 ·
        </TransferLink>
      ))}
      {spent && (
        <span className="text-xs text-ink-3">
          一笔转账最多分 {BALANCE_LIMITS.returnsPerTransfer}{" "}
          次退回，这笔不能再退了。
        </span>
      )}
    </span>
  );
}

/**
 * What 转账 opens with from one already made. Turned down by Credit 站, all
 * of it again, still to be confirmed; not a key's (its site sends its own
 * again), nor to an account that never can. Else the person alone. None
 * for an 额度包, bought from the site.
 */
function againPrefill(transfer: BalanceTransferDetail): TransferPrefill | null {
  if (transfer.purpose === "share_pack") return null;
  const { username } = transfer.counterpart;
  if (
    transfer.status === "not_sent" &&
    !transfer.apiKeyName &&
    transfer.withdrawal?.failure !== "self_payment"
  )
    return {
      username,
      destination: transfer.destination,
      amount: inputAmount(transfer.amountMinor),
      remark: transfer.remark ?? undefined,
    };
  return { username };
}

/** What the dialog says of one, a line each; nothing left blank. */
function transferLines(
  transfer: BalanceTransferDetail,
  onOpen: (id: string) => void,
) {
  const { original, returned } = transfer;
  const out = transfer.direction === "out";
  // One of its own, not what a 打赏 or an 额度包 was paid with: their 备注
  // and way of sending were the site's to write.
  const plain = transfer.purpose === "transfer";
  const lines: { label: string; value: ReactNode }[] = [
    {
      label: out ? (transfer.returnOf ? "退给" : "转给") : "来自",
      value: (
        <span className="flex items-start gap-2">
          <Avatar
            name={transfer.counterpart.displayName}
            src={transfer.counterpart.avatarUrl}
            size={20}
          />
          {/* A long name wraps beside the face, not under it. */}
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="min-w-0">
              {transfer.counterpart.displayName} @
              {transfer.counterpart.username}
            </span>
            <span className="text-xs whitespace-nowrap text-ink-3">
              数字 ID {transfer.counterpart.userId}
            </span>
          </span>
        </span>
      ),
    },
    {
      label: "数量",
      value: (
        <Fish
          minor={out ? -transfer.amountMinor : transfer.amountMinor}
          signed
        />
      ),
    },
    {
      label: "到哪",
      value:
        transfer.destination === "credit"
          ? `${out ? "对方" : "你"}的 Credit 账户`
          : `${out ? "对方" : "你"}的🐟额`,
    },
  ];
  if (transfer.destination === "credit")
    lines.push({
      label: "状态",
      value: (
        <span className="grid justify-items-start gap-1">
          <StatusChip tone={transferStatusTone[transfer.status]}>
            {transferStatusText[transfer.status]}
          </StatusChip>
          {transfer.status === "sending" && transfer.withdrawal && (
            <span className="text-xs text-ink-3">
              {withdrawalWaitText(transfer.withdrawal)}
            </span>
          )}
          {transfer.status === "not_sent" && (
            <span className="text-xs text-ink-3">
              🐟 已退回你的🐟额。
              {transfer.withdrawal?.failure
                ? notSentText[transfer.withdrawal.failure]
                : ""}
            </span>
          )}
        </span>
      ),
    });
  if (plain && transfer.remark)
    lines.push({ label: "备注", value: transfer.remark });
  if (transfer.tip)
    lines.push({
      label: "留言",
      value: transfer.tip.message ? (
        <span className="whitespace-pre-line">
          {transfer.tip.message}
          {/* Hidden from the card's others; both sides of it still read it. */}
          {transfer.tip.messageHidden && (
            <span className="text-ink-3">（已隐藏）</span>
          )}
        </span>
      ) : (
        <span className="text-ink-3">没有留言</span>
      ),
    });
  if (original)
    lines.push({
      label: "退的是",
      value: (
        <TransferLink
          id={original.id}
          onOpen={onOpen}
          end={`${fishText(original.amountMinor)} 🐟`}
        >
          {out
            ? `对方 ${clockLabel(original.createdAt)} 转来的`
            : `你 ${clockLabel(original.createdAt)} 转给对方的`}
        </TransferLink>
      ),
    });
  if (returned)
    lines.push({
      label: "已退回",
      value: (
        <ReturnedLines
          returned={returned}
          spent={
            !out &&
            transfer.returnableMinor === 0 &&
            returned.totalMinor < transfer.amountMinor
          }
          onOpen={onOpen}
        />
      ),
    });
  if (plain && out && !transfer.returnOf)
    lines.push({
      label: "从哪转",
      value: transfer.apiKeyName ? `密钥「${transfer.apiKeyName}」` : "网页",
    });
  lines.push({
    label: "编号",
    value: (
      <span className="flex items-center gap-1">
        <span className="truncate font-mono text-xs">{transfer.id}</span>
        <CopyButton value={transfer.id} label="编号" />
      </span>
    ),
  });
  if (transfer.outTransferNo)
    lines.push({
      label: "转账单号",
      value: (
        <span className="font-mono text-xs">{transfer.outTransferNo}</span>
      ),
    });
  return lines;
}
