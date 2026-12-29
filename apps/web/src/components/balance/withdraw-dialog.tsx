import type { CreateWithdrawalInput } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  type BalancePage,
  useWithdrawalActions,
  writeFailureText,
} from "../../lib/balance";
import type { SessionUser } from "../../lib/session";
import { inputAmount, typedAmount } from "../../lib/units";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { Field, isPlainEnter, TextInput } from "../ui/field";
import { fishText } from "../ui/fish";
import { Reveal } from "../ui/reveal";
import { AvailableLine } from "./available-line";
import { typedMinor } from "./states";
import { useKeptOnceRequest } from "./transfer";

/** No answer, or 500 and up: whether it went is not known. */
const withdrawUnsureText =
  "没有收到结果，这笔转出可能已经申请好了。再点一次“转出”就知道结果，不会重复转出。";

/**
 * 转出: how much leaves 🐟额, in 🐟 (docs/balance-design.md §5.1). What
 * arrives is not shown: Credit may take its 分发费 on the way, and the
 * dialog says so. Asked for once, it is sent by itself; the page goes to
 * the 转出 to follow it.
 */
export function WithdrawDialog({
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
  /** 再转出一次: what was asked for, as an amount; the box starts at it. */
  prefill?: string;
}) {
  const inputId = useId();
  const once = useKeptOnceRequest<CreateWithdrawalInput>("withdraw", user.id);
  // At least 1 🐟; under 1 only all of 可用 at once (balance-design §5).
  const allOnly =
    availableMinor > 0 && availableMinor < settings.withdrawMinMinor;
  // Null until something is typed. The box starts at the 转出 whose outcome
  // is unknown, as it was: the same press is the same request (sweep
  // 2026-11-21 E1). Else at `prefill`, or at the one amount that goes.
  const [own, setOwn] = useState<string | null>(null);
  const typed =
    own ??
    once.kept()?.amount ??
    prefill ??
    (allOnly ? inputAmount(availableMinor) : "");
  const [error, setError] = useState<string | null>(null);
  const { create } = useWithdrawalActions(user.id);
  const navigate = useNavigate();
  const minor = typedMinor(typed);
  const ask = { by: "debit" as const, amount: typedAmount(typed) };
  // The ask whose outcome is unknown goes again as it was: the server looks
  // its id up before it checks 可用, so 可用 read since (lower, if it went
  // through) must not hold it back (sweep 2026-11-21 E1).
  const bound =
    minor === null || minor <= 0 || once.unsure(ask)
      ? null
      : allOnly && minor !== availableMinor
        ? `现在只能转出全部的 ${fishText(availableMinor)} 🐟。`
        : minor < settings.withdrawMinMinor && minor !== availableMinor
          ? `一笔转出至少 ${fishText(settings.withdrawMinMinor)} 🐟。`
          : minor > settings.withdrawMaxMinor
            ? `一笔转出最多 ${fishText(settings.withdrawMaxMinor)} 🐟。`
            : minor > availableMinor
              ? `可用只有 ${fishText(Math.max(0, availableMinor))} 🐟。`
              : null;
  const ready = minor !== null && minor > 0 && bound === null;
  const busy = create.isPending;
  const submit = async () => {
    if (!ready || busy) return;
    setError(null);
    // Held as it goes: 可用, read again meanwhile, starts the box elsewhere.
    setOwn(typed);
    try {
      const { withdrawal } = await create.mutateAsync(
        once.input(ask, { settingsVersion: settings.version }),
      );
      once.settle();
      onClose();
      void navigate({
        to: "/balance/out/$withdrawalId",
        params: { withdrawalId: withdrawal.id },
      });
    } catch (failure) {
      // Turned down (a rate that changed meanwhile: the page reads it
      // again; the box stays): a new request next time. No answer, or 500
      // and up: the same one, so it cannot go twice (sweep 2026-11-21 E1).
      once.settle(failure);
      setError(writeFailureText(failure, withdrawUnsureText));
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setOwn(null);
        setError(null);
      }}
      busy={busy}
      title="转出🐟额"
      text={`发到你的 Credit 账户 @${user.username}，Credit 站可能会收取分发费。`}
      // Opened again on the one whose outcome is unknown: said again.
      error={error ?? (!busy && once.unsure(ask) ? withdrawUnsureText : null)}
      actions={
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
            {busy ? "正在申请…" : "转出"}
          </Button>
        </>
      }
    >
      <Field label="转出数量" htmlFor={inputId}>
        <TextInput
          id={inputId}
          inputMode="decimal"
          suffix="🐟"
          value={typed}
          placeholder="0.00"
          onChange={(event) => setOwn(event.target.value)}
          onKeyDown={(event) => {
            if (isPlainEnter(event)) void submit();
          }}
        />
        <AvailableLine
          availableMinor={availableMinor}
          most={
            // The one amount that goes is in the box already.
            availableMinor <= 0 || (allOnly && minor === availableMinor)
              ? null
              : Math.min(availableMinor, settings.withdrawMaxMinor)
          }
          onFill={(amount) => {
            setOwn(amount);
            // Under 1 🐟 the button goes as it is pressed: on to the box.
            if (allOnly) document.getElementById(inputId)?.focus();
          }}
        >
          {availableMinor <= 0
            ? "现在没有可以转出的🐟"
            : allOnly
              ? `可用 ${fishText(availableMinor)} 🐟，不到 ${fishText(settings.withdrawMinMinor)} 🐟 时只能全部转出`
              : `可用 ${fishText(availableMinor)} 🐟，一笔最多 ${fishText(settings.withdrawMaxMinor)} 🐟`}
        </AvailableLine>
      </Field>
      <p className="text-xs text-ink-3">
        你需要先登录过一次 Credit 站。本站每天能发出的 LDC
        有上限，当天发完了就顺延到第二天。
      </p>
      {/* Only once an amount is out of bounds, and which bound. */}
      <Reveal show={bound !== null}>
        <p className="text-xs text-danger">{bound}</p>
      </Reveal>
    </ConfirmDialog>
  );
}
