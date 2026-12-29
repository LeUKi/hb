import { type CreateTopupInput, quoteTopup } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import {
  type BalancePage,
  goToCashier,
  useTopupActions,
  writeFailureText,
} from "../../lib/balance";
import type { SessionUser } from "../../lib/session";
import { inputAmount, typedAmount } from "../../lib/units";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { Field, TextInput } from "../ui/field";
import { fishText } from "../ui/fish";
import { Reveal } from "../ui/reveal";
import { PlusBadge } from "./plus";
import { typedMinor } from "./states";
import { useKeptOnceRequest } from "./transfer";

/** No answer, or 500 and up: whether it went is not known. */
const topupUnsureText =
  "没有收到结果，这笔转入可能已经下单。再点一次“去 Credit 站确认”，会接着用这一笔，不会重复下单。";

/**
 * 转入: two boxes side by side, what Credit takes and what arrives; either
 * one works out the other (docs/balance-design.md §3.1). 去 Credit 站确认
 * opens Credit's cashier in this tab; Credit brings it back to the 转入.
 */
export function TopupDialog({
  open,
  onClose,
  user,
  settings,
  plusOnly,
  prefill,
}: {
  open: boolean;
  onClose: () => void;
  user: SessionUser;
  settings: BalancePage["settings"];
  /** 转入 is PLUS's (转入对所有人开放 is off): the title carries its mark. */
  plusOnly: boolean;
  /** 重新转入: what was to arrive, as an amount; the box starts at it. */
  prefill?: string;
}) {
  const ids = { debit: useId(), credit: useId() };
  const once = useKeptOnceRequest<CreateTopupInput>("topup", user.id);
  // A blank form, or the 转入 whose outcome is unknown as it was: the same
  // press is the same order (sweep 2026-11-21 E1).
  const keptTyped = () => {
    const kept = once.kept();
    return kept
      ? { by: kept.by, value: kept.amount }
      : { by: "credit" as const, value: prefill ?? "" };
  };
  const [typed, setTyped] = useState<{ by: "debit" | "credit"; value: string }>(
    keptTyped,
  );
  const [error, setError] = useState<string | null>(null);
  const { create } = useTopupActions(user.id);
  const navigate = useNavigate();
  const minor = typedMinor(typed.value);
  const quote =
    minor === null || minor <= 0
      ? null
      : quoteTopup(
          settings.topupFeePercent,
          typed.by === "debit" ? { debitMinor: minor } : { creditMinor: minor },
        );
  const inRange =
    quote !== null &&
    quote.debitMinor >= settings.topupMinMinor &&
    quote.debitMinor <= settings.topupMaxMinor;
  const shown = (box: "debit" | "credit") =>
    typed.by === box
      ? typed.value
      : quote
        ? inputAmount(box === "debit" ? quote.debitMinor : quote.creditMinor)
        : "";
  const busy = create.isPending;
  const ask = { by: typed.by, amount: typedAmount(typed.value) };
  const submit = async () => {
    if (!quote || !inRange || busy) return;
    setError(null);
    try {
      const { topup, cashierUrl } = await create.mutateAsync(
        once.input(ask, { settingsVersion: settings.version }),
      );
      once.settle();
      if (cashierUrl) goToCashier(cashierUrl);
      else {
        onClose();
        void navigate({
          to: "/balance/$topupId",
          params: { topupId: topup.id },
        });
      }
    } catch (failure) {
      // Turned down (a rate that changed meanwhile: the page reads it
      // again; the boxes stay): a new request next time. No answer: the
      // same order again (sweep 2026-11-21 E1).
      once.settle(failure);
      setError(writeFailureText(failure, topupUnsureText));
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setTyped(keptTyped());
        setError(null);
      }}
      busy={busy}
      title={
        <span className="inline-flex items-center gap-2">
          转入🐟额
          {plusOnly && <PlusBadge />}
        </span>
      }
      text="在 Credit 站收银台确认，需要登录 Credit 站并输入安全密码。流转费由 Credit 站收取，本站不另外收费。"
      // Opened again on the one whose outcome is unknown: said again.
      error={error ?? (!busy && once.unsure(ask) ? topupUnsureText : null)}
      actions={
        <>
          <Button onClick={onClose} aria-disabled={busy || undefined}>
            返回
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            aria-disabled={!inRange || busy || undefined}
            data-disabled={!inRange || undefined}
          >
            {busy ? "正在下单…" : "去 Credit 站确认"}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Credit 扣除" htmlFor={ids.debit}>
          <TextInput
            id={ids.debit}
            inputMode="decimal"
            suffix="LDC"
            value={shown("debit")}
            placeholder="0.00"
            onChange={(event) =>
              setTyped({ by: "debit", value: event.target.value })
            }
          />
        </Field>
        <Field label="到账" htmlFor={ids.credit}>
          <TextInput
            id={ids.credit}
            inputMode="decimal"
            suffix="🐟"
            value={shown("credit")}
            placeholder="0.00"
            onChange={(event) =>
              setTyped({ by: "credit", value: event.target.value })
            }
          />
        </Field>
      </div>
      <p className="text-xs text-ink-3">
        流转费{" "}
        {quote
          ? `${fishText(quote.feeMinor)} LDC（${settings.topupFeePercent}%）`
          : `${settings.topupFeePercent}%`}
      </p>
      <Reveal show={inRange && quote.debitMinor > settings.topupDailyHintMinor}>
        <p className="text-xs text-warning">
          Credit 站每天最多能花出 800–2,000 LDC（按你在 Credit
          站的等级），超出会失败。
        </p>
      </Reveal>
      {/* Only once an amount is out of bounds, and which bound. */}
      <Reveal show={quote !== null && !inRange}>
        <p className="text-xs text-danger">
          {quote !== null && quote.debitMinor < settings.topupMinMinor
            ? `一笔转入至少 ${fishText(settings.topupMinMinor)} LDC。`
            : `一笔转入最多 ${fishText(settings.topupMaxMinor)} LDC。`}
        </p>
      </Reveal>
    </ConfirmDialog>
  );
}
