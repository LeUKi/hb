import {
  BALANCE_LIMITS,
  type BalanceTransfer,
  type BalanceTransferDetail,
  type ReturnTransferInput,
} from "@hb/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { useReturnTransfer, writeFailureText } from "../../lib/balance";
import { goldWhenSeen } from "../../lib/gold";
import type { SessionUser } from "../../lib/session";
import { inputAmount, typedAmount } from "../../lib/units";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { Field, TextInput } from "../ui/field";
import { fishText } from "../ui/fish";
import { PersonLine } from "../ui/person-line";
import { Reveal, Swap } from "../ui/reveal";
import { AvailableLine } from "./available-line";
import { DoneDisc } from "./order-mark";
import { typedMinor } from "./states";
import { useKeptOnceRequest } from "./transfer";

/** No answer, or 500 and up: whether it went is not known. */
const returnUnsureText =
  "没有收到结果，这笔可能已经退回给对方了。再点一次“退回”就知道结果，不会重复退。";

/**
 * 退回 (docs/balance-design.md §16): a 转账 one received, back to the one
 * who made it, PLUS or not. Whom it goes to is not chosen, so there is no
 * confirmation on top: the button names the amount. The box starts at all
 * that can go: what is left of the 转账, or 可用 if that is less.
 */
export function ReturnDialog({
  open,
  onClose,
  onClosed,
  user,
  transfer,
  availableMinor,
}: {
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  user: SessionUser;
  transfer: BalanceTransferDetail;
  availableMinor: number;
}) {
  const ids = { amount: useId(), remark: useId() };
  const once = useKeptOnceRequest<ReturnTransferInput>(
    `return:${transfer.id}`,
    user.id,
  );
  const send = useReturnTransfer(user.id, transfer.id);
  const { counterpart } = transfer;
  // An API rolled back to before 退回 does not say how much is left.
  const now = {
    left: transfer.returnableMinor ?? 0,
    available: availableMinor,
  };
  // Held as it goes: both are read again meanwhile, and what is said of
  // them would change under the press.
  const [held, setHeld] = useState<typeof now | null>(null);
  const { left, available } = held ?? now;
  const most = Math.max(0, Math.min(left, available));
  // Null until something is typed. A 退回 whose outcome is unknown comes
  // back as it was: the same press is the same request (as in 转出).
  const [own, setOwn] = useState<string | null>(null);
  const typed =
    own ?? once.kept()?.amount ?? (most > 0 ? inputAmount(most) : "");
  const [ownRemark, setRemark] = useState<string | null>(null);
  const remark = ownRemark ?? once.kept()?.remark ?? "";
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<BalanceTransfer | null>(null);
  const minor = typedMinor(typed);
  const ask = {
    amount: typedAmount(typed),
    remark: remark.trim() || undefined,
  };
  // Asked again as it was, 可用 and what is left may be lower by it already.
  const unsure = once.unsure(ask);
  // The lower of the two, or the next amount typed would be refused too.
  // None of either: the line above it, or the last try's error, says so.
  const bound =
    minor === null || minor <= most || most === 0 || unsure
      ? null
      : available < left
        ? `可用只有 ${fishText(available)} 🐟。`
        : `最多还能退 ${fishText(left)} 🐟。`;
  const remarkTooLong =
    Array.from(remark.trim()).length > BALANCE_LIMITS.transferRemarkMax;
  const ready =
    minor !== null && minor > 0 && (unsure || minor <= most) && !remarkTooLong;
  const busy = send.isPending;
  // Put in with its words, a status line is often not read out: focus goes
  // to it, and gold falls off its ✓, as in 转账.
  const result = useRef<HTMLParagraphElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!done) return;
    result.current?.focus({ preventScroll: true });
    return goldWhenSeen(() => mark.current, { delay: 300 });
  }, [done]);
  const submit = async () => {
    if (!ready || busy) return;
    setError(null);
    setOwn(typed);
    setRemark(remark);
    setHeld(now);
    try {
      const { transfer: made } = await send.mutateAsync(once.input(ask, {}));
      once.settle();
      setDone(made);
    } catch (failure) {
      once.settle(failure);
      setHeld(null);
      setError(writeFailureText(failure, returnUnsureText));
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setOwn(null);
        setRemark(null);
        setHeld(null);
        setError(null);
        setDone(null);
        onClosed();
      }}
      busy={busy}
      title="退回转账"
      text="从你的可用里扣，当场存进对方的🐟额，退回后不能撤回。"
      // Opened again on the one whose outcome is unknown: said again.
      error={error ?? (!busy && !done && unsure ? returnUnsureText : null)}
      actions={
        done ? (
          <Button onClick={onClose}>关闭</Button>
        ) : (
          <>
            <Button onClick={onClose} aria-disabled={busy || undefined}>
              返回
            </Button>
            <Button
              variant="primary"
              onClick={() => void submit()}
              aria-disabled={!ready || busy || undefined}
              data-disabled={!ready || undefined}
            >
              {busy
                ? "正在退回…"
                : minor !== null && minor > 0
                  ? `退回 ${fishText(minor)} 🐟`
                  : "退回"}
            </Button>
          </>
        )
      }
    >
      <Swap id={done ? "done" : "form"}>
        {done ? (
          <div className="flex items-center gap-3">
            <DoneDisc ref={mark} />
            <p
              ref={result}
              tabIndex={-1}
              className="min-w-0 text-sm text-ink outline-none"
            >
              {`已退回给 @${done.counterpart.username} ${fishText(done.amountMinor)} 🐟。`}
            </p>
          </div>
        ) : (
          <div className="grid gap-4">
            <Field label="退给">
              <PersonLine person={counterpart}>
                <span className="text-xs text-ink-3 tabular-nums">
                  数字 ID {counterpart.userId}
                </span>
              </PersonLine>
            </Field>
            <Field label="数量" htmlFor={ids.amount}>
              <TextInput
                id={ids.amount}
                inputMode="decimal"
                suffix="🐟"
                value={typed}
                placeholder="0.00"
                onChange={(event) => setOwn(event.target.value)}
              />
              <AvailableLine
                availableMinor={most}
                most={most > 0 ? most : null}
                onFill={setOwn}
              >
                {available > 0
                  ? `还能退 ${fishText(left)} 🐟，可用 ${fishText(available)} 🐟`
                  : `可用 ${fishText(available)} 🐟，现在没有可以退的🐟`}
              </AvailableLine>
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
    </ConfirmDialog>
  );
}
