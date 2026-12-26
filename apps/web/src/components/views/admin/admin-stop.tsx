import { type ReactNode, useRef, useState } from "react";
import { failureText } from "../../../lib/activities";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { Button } from "../../ui/button";
import { Field, TextInput } from "../../ui/field";

/**
 * A 站长's 停用 (redesign/07 §10), asked first and said in full, with why
 * when its owner is to read it; `stopped` goes in the button's place. The
 * dialog stays through the row's change: a refusal (stopped meanwhile) is
 * read there, and then there is nothing left to try.
 */
export function StopButton({
  children = "停用",
  size = "sm",
  label,
  stopped = null,
  title,
  text,
  reason: asked,
  run,
}: {
  /** The button's words. */
  children?: ReactNode;
  size?: "sm" | "xs";
  /** Which one, for a screen reader, where every row has the same button. */
  label?: string;
  /** No longer in use: what the row says instead of the button. */
  stopped?: ReactNode;
  title: string;
  text: string;
  /** Why, which it does not go without: who reads it, and how long it is. */
  reason?: { hint: string; maxLength: number };
  /** The request; `reason` is "" where none is asked for. */
  run: (reason: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The second press of a double click comes before 正在停用… is drawn, and
  // still finds `busy` false: this one knows.
  const sending = useRef(false);
  const ready = !asked || reason.trim() !== "";
  const over = Boolean(stopped) && error !== null;
  const close = () => {
    if (sending.current) return;
    setOpen(false);
    setError(null);
  };
  const submit = async () => {
    if (sending.current || !ready) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await run(reason.trim());
      setOpen(false);
    } catch (failure) {
      setError(failureText(failure, "停用没有完成。可以再试一次。"));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      {stopped ?? (
        <Button
          size={size}
          variant="danger"
          aria-label={label}
          onClick={() => setOpen(true)}
        >
          {children}
        </Button>
      )}
      <ConfirmDialog
        open={open}
        onClose={close}
        busy={busy}
        title={title}
        text={text}
        error={error}
        actions={
          <>
            <Button aria-disabled={busy || undefined} onClick={close}>
              {over ? "关闭" : "取消"}
            </Button>
            {!over && (
              <Button
                variant="danger"
                aria-disabled={busy || !ready || undefined}
                onClick={() => void submit()}
              >
                {busy ? "正在停用…" : error ? "再试一次" : "停用"}
              </Button>
            )}
          </>
        }
      >
        {asked && (
          <Field label="原因" hint={asked.hint}>
            <TextInput
              value={reason}
              maxLength={asked.maxLength}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
        )}
      </ConfirmDialog>
    </>
  );
}
