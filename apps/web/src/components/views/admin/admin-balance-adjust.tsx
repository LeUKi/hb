import { BALANCE_LIMITS, type BalanceAdjustmentInput } from "@hb/contracts";
import { useId, useState } from "react";
import {
  useAdminUserBalance,
  useBalanceAdmin,
} from "../../../lib/admin-balance";
import { useOnceRequest, writeFailureText } from "../../../lib/balance";
import { cn } from "../../../lib/cn";
import { useIdentity } from "../../../lib/session";
import { typedAmount } from "../../../lib/units";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { Button } from "../../ui/button";
import { ChoiceCards, Field, TextInput } from "../../ui/field";
import { Fish, fishText } from "../../ui/fish";
import { Reveal } from "../../ui/reveal";

export type AdjustStart = {
  direction: "add" | "deduct";
  /** "88.00" */
  amount: string;
  reason: string;
};

const BLANK: AdjustStart = { direction: "add", amount: "", reason: "" };

/**
 * 调整: 补加 or 扣回 first, then how much and why (the person sees the
 * reason), with what they have before and after. `start` fills it in (扣回
 * of a refunded 转入); `onDone` once it is written, with what it was: the
 * direction can be changed here.
 */
export function AdjustDialog({
  userId,
  open,
  onClose,
  start = BLANK,
  onDone,
}: {
  userId: string;
  open: boolean;
  onClose: () => void;
  start?: AdjustStart;
  onDone?: (made: Pick<BalanceAdjustmentInput, "direction">) => void;
}) {
  const query = useAdminUserBalance(userId, open);
  const identity = useIdentity();
  const actions = useBalanceAdmin(identity.csrfToken ?? "");
  const [direction, setDirection] = useState(start.direction);
  const [amount, setAmount] = useState(start.amount);
  const [reason, setReason] = useState(start.reason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One request per adjustment, kept across a close while its outcome is
  // unknown: the same one again is the very same request, never a second
  // 补加 or 扣回 (lib/balance.ts; sweep 2026-11-21 ADM-4).
  const once = useOnceRequest<BalanceAdjustmentInput>();
  const ids = { amount: useId(), reason: useId() };
  // "1,234.50" copied from what is shown above it is 1234.50.
  const typed = typedAmount(amount);
  const amountOk = /^\d{1,7}(\.\d{1,2})?$/.test(typed) && Number(typed) > 0;
  const ok = amountOk && reason.trim().length > 0;
  const ask = { direction, amount: typed, reason: reason.trim() };
  const minor = amountOk ? Math.round(Number(typed) * 100) : 0;
  // While it is written and read again, before and after stay as asked.
  const [asked, setAsked] = useState<number | null>(null);
  const available = asked ?? query.data?.account.availableMinor;
  const after =
    available === undefined || minor === 0
      ? null
      : available + (direction === "add" ? minor : -minor);
  // Neither stops it: a 0 too many, and a 扣回 past what is there, are
  // things to see before pressing.
  const caution =
    minor > BALANCE_LIMITS.ownerAdjustMaxMinor
      ? "比平时大很多，看一下有没有多打一个 0。"
      : after !== null && after < 0 && direction === "deduct"
        ? "扣完以后可用会变成负数，这个人再收到🐟时会先补上。"
        : null;
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    setAsked(query.data?.account.availableMinor ?? null);
    try {
      await actions.adjust(userId, once.input(ask, {}));
      once.settle();
      onClose();
      onDone?.(ask);
    } catch (failure) {
      once.settle(failure);
      setAsked(null);
      setError(
        writeFailureText(
          failure,
          "没有收到结果，这笔调整可能已经记上了。看一下这个人的🐟额和明细，或者再点一次，不会重复记。",
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setAsked(null);
        // One whose outcome is unknown stays as it was, with what was said
        // about it: opened again, it shows, and goes as the same request.
        // Anything else starts afresh (sweep 2026-11-21 ADM-4).
        if (once.unsure(ask)) return;
        setDirection(start.direction);
        setAmount(start.amount);
        setReason(start.reason);
        setError(null);
      }}
      busy={busy}
      title="调整🐟额"
      text="记下以后不能改，也不能删。原因会写在这个人的明细里。"
      error={error}
      actions={
        <>
          <Button
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            返回
          </Button>
          <Button
            variant={direction === "deduct" ? "danger" : "primary"}
            aria-disabled={!ok || busy || undefined}
            data-disabled={!ok || undefined}
            onClick={() => void submit()}
          >
            {busy ? "正在保存…" : direction === "add" ? "补加" : "扣回"}
          </Button>
        </>
      }
    >
      <ChoiceCards
        label="调整方向"
        value={direction}
        onChange={setDirection}
        options={[
          {
            value: "add",
            title: "补加",
            description: "给这个人的可用加上🐟。",
          },
          {
            value: "deduct",
            title: "扣回",
            description: "从这个人的可用里扣掉，可以扣成负数。",
          },
        ]}
      />
      <div className="flex flex-col gap-2">
        <Field
          label="数量"
          htmlFor={ids.amount}
          error={amount && !amountOk ? "请填正数，最多两位小数" : null}
        >
          <TextInput
            id={ids.amount}
            inputMode="decimal"
            suffix="🐟"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </Field>
        {/* There before a number is, so typing one moves nothing. */}
        <p
          className="min-h-5 text-sm text-ink-2 tabular-nums"
          aria-live="polite"
        >
          {available === undefined ? (
            query.isError ? (
              "可用没有读到，不影响调整。"
            ) : (
              "可用 …"
            )
          ) : after === null ? (
            <>
              可用 <Fish minor={available} />
            </>
          ) : (
            <>
              可用 {fishText(available)} →{" "}
              <Fish
                minor={after}
                className={cn(
                  "font-medium",
                  caution ? "text-warning" : "text-ink",
                )}
              />
            </>
          )}
        </p>
        <Reveal show={caution !== null}>
          <p className="text-sm text-warning">{caution}</p>
        </Reveal>
      </div>
      <Field label="原因" htmlFor={ids.reason} hint="这个人能看到。">
        <TextInput
          id={ids.reason}
          maxLength={200}
          value={reason}
          placeholder="例如：Credit 站退款后扣回"
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
    </ConfirmDialog>
  );
}
