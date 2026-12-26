import {
  type AdminSendControl,
  adminPausePaymentsSchema,
  resumePaymentsCommand,
} from "@hb/contracts";
import { useId, useRef, useState } from "react";
import { failureText } from "../../../lib/activities";
import { usePausePayments } from "../../../lib/admin";
import { clockLabel } from "../../../lib/roster-time";
import { useIdentity } from "../../../lib/session";
import { ConfirmDialog } from "../../shell/confirm-dialog";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { Field, TextInput } from "../../ui/field";
import { Reveal } from "../../ui/reveal";
import { radius, Squircle } from "../../ui/squircle";

/** Why 真实付款 is stopped, while it is this page that stopped it. */
export const pauseText = ({ pause }: AdminSendControl) =>
  pause && `${clockLabel(pause.at)} 暂停，原因：${pause.reason}`;

/**
 * 暂停付款, under 运行情况's first line (redesign/07 §10): the button while
 * payments go out; once they do not, whoever stopped them, the command that
 * lets them out again, which no page can (api: admin/payment-pause.ts).
 */
export function PaymentPause({ control }: { control: AdminSendControl }) {
  const [asking, setAsking] = useState(false);
  const resumeId = useId();
  return (
    <>
      <Reveal show={control.on} className="ml-6.5">
        <Button
          size="xs"
          variant="quiet"
          aria-haspopup="dialog"
          onClick={() => setAsking(true)}
        >
          暂停付款
        </Button>
      </Reveal>
      <Reveal show={!control.on} className="ml-6.5">
        <Resume
          id={resumeId}
          command={resumePaymentsCommand(control.version)}
        />
      </Reveal>
      <PauseDialog
        // Paused after all, though the request got no answer, or from
        // another window: nothing is left to ask.
        open={asking && control.on}
        onClose={() => setAsking(false)}
        onClosed={() => {
          setAsking(false);
          // The button that opened it is gone once they are paused.
          if (document.activeElement === document.body)
            document.getElementById(resumeId)?.focus({ preventScroll: true });
        }}
      />
    </>
  );
}

function Resume({ id, command }: { id: string; command: string }) {
  return (
    <div id={id} tabIndex={-1} className="grid gap-1.5 outline-none">
      <p className="text-sm text-ink-2">
        要恢复，在电脑上的项目文件夹里运行下面这条命令。几分钟内开始接着发；等着的商户多时分批发，全部发完要更久。
      </p>
      <Squircle radius={radius.callout}>
        <div className="grid gap-1 bg-fill py-2.5 pr-2 pl-3.5">
          <code className="pr-1.5 font-mono text-[13px] leading-5 [overflow-wrap:anywhere] text-ink">
            {command}
          </code>
          {/* On a line of its own: 已复制 beside the command would wrap it anew. */}
          <CopyButton
            value={command}
            label="恢复付款的命令"
            className="justify-self-end"
          />
        </div>
      </Squircle>
    </div>
  );
}

function PauseDialog({
  open,
  onClose,
  onClosed,
}: {
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}) {
  const { csrfToken } = useIdentity();
  const pause = usePausePayments(csrfToken ?? "");
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = adminPausePaymentsSchema.safeParse({ reason });
  const problem =
    !read.success && (tried || reason.trim() !== "")
      ? read.error.issues[0]?.message
      : undefined;
  // Set before the press is drawn: a second click in the same moment would
  // send it twice.
  const sent = useRef(false);
  const submit = () => {
    if (sent.current) return;
    setTried(true);
    if (!read.success) return;
    sent.current = true;
    setError(null);
    pause.mutate(read.data.reason, {
      onSuccess: onClose,
      onError: (failure) =>
        setError(
          failureText(
            failure,
            "暂停没有完成：网络或服务出了问题，结果还没确认。可以再试一次。",
          ),
        ),
      onSettled: () => {
        sent.current = false;
      },
    });
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setReason("");
        setTried(false);
        setError(null);
        onClosed();
      }}
      busy={pause.isPending}
      title="暂停真实付款？"
      text="马上停止发出 LDC：领到的奖励、转出、转到 Credit 账户的转账和账户验证都先不发，排着队等恢复。已经发出去的那一笔照常等结果。"
      error={error}
      actions={
        <>
          <Button
            aria-disabled={pause.isPending || undefined}
            onClick={() => {
              if (!pause.isPending) onClose();
            }}
          >
            返回
          </Button>
          <Button
            variant="danger"
            aria-disabled={pause.isPending || undefined}
            onClick={submit}
          >
            {pause.isPending ? "正在暂停…" : "暂停付款"}
          </Button>
        </>
      }
    >
      <p className="text-sm text-ink-2">
        红包照样能开放和领取。查单、转入、打赏、🐟额之间的转账和三方积分不受影响。
      </p>
      <p className="text-sm text-ink">
        网页上不能恢复。要恢复，得在电脑上的项目文件夹里运行一条命令，暂停以后这里会写出来。
      </p>
      <Field label="原因" htmlFor={reasonId} error={problem}>
        <TextInput
          id={reasonId}
          value={reason}
          invalid={Boolean(problem)}
          autoComplete="off"
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
    </ConfirmDialog>
  );
}
