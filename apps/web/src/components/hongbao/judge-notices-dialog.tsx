import { formatCount } from "@hb/contracts";
import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import {
  type JudgeNoticesRequest,
  judgeNoticesAtom,
} from "../../lib/judge-notices";
import {
  judgeReserved,
  useNoticeSettings,
  watchWords,
} from "../../lib/notices";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import {
  AddNoticesLink,
  AddNoticesSteps,
  standIn,
} from "./notice-short-dialog";

/**
 * How many were added in the 小程序 since the server counted, while some are
 * missing: their 可用 and those set aside for this 红包, read as 红包广场's
 * dialog reads them. Only what came since counts: 可用 has ones too close to
 * their end for this, which the server leaves out.
 */
function useAdded(request: JudgeNoticesRequest | null) {
  const asking = request !== null && request.missing > 0;
  const { data, dataUpdatedAt, refetch } = useNoticeSettings(asking, "beside");
  // Counted now, not up to staleTime ago: what is added is told from this.
  useEffect(() => {
    if (asking) void refetch({ cancelRefetch: false });
  }, [asking, refetch]);
  const had = useRef<{ of: JudgeNoticesRequest; count: number } | null>(null);
  if (!request) had.current = null;
  if (!request || !data?.mini) return { added: 0, lapsing: 0 };
  const count = data.mini.free + judgeReserved(data.mini, request.activityId);
  // Asked again in the same dialog, the server has just counted those too.
  if (
    had.current?.of !== request &&
    (had.current || dataUpdatedAt >= request.at)
  )
    had.current = { of: request, count };
  const since = had.current;
  if (since?.of !== request) return { added: 0, lapsing: 0 };
  // One went to something else meanwhile: the next one added still counts.
  // Sent too early, it is only counted again.
  since.count = Math.min(since.count, count);
  return {
    added: count - since.count,
    lapsing: Math.max(0, since.count - request.usable),
  };
}

/**
 * 判定器微通知 (docs/judge-wake-design.md §4): before the first submission to
 * a 红包 whose 判定器 calls people back, how many are set aside and why.
 * With enough, one press sets them aside and submits; too few, the way to
 * add them, as 红包广场's dialog shows it, and it submits by itself once
 * there are enough. Closed, nothing is submitted.
 */
export function JudgeNoticesDialog() {
  const request = useAtomValue(judgeNoticesAtom);
  // Closing, it keeps showing what it showed as it fades.
  const last = useRef(request);
  if (request) last.current = request;
  const shown = request ?? last.current;
  const { added, lapsing } = useAdded(request);
  const left = (shown?.missing ?? 0) - added;
  // The count said, kept as it was while it is on its way.
  const said = useRef(1);
  if (request && left > 0) said.current = left;
  const enough = request !== null && request.missing > 0 && left <= 0;
  useEffect(() => {
    if (enough) request?.resolve(true);
  }, [enough, request]);
  const short = (shown?.missing ?? 0) > 0;
  const sending = shown?.agreed === true;
  const need = formatCount(shown?.need ?? 0);
  const usable = formatCount((shown?.usable ?? 0) + added);
  const close = () => request?.resolve(false);
  return (
    <ConfirmDialog
      open={request !== null}
      onClose={close}
      // Agreed, the submission is on its way: it closes on its answer.
      busy={sending}
      title={
        short
          ? `还差 ${formatCount(said.current)} 条微通知`
          : `预留 ${need} 条微通知`
      }
      text={`${watchWords.judge(shown?.need ?? 0)}。${
        short ? "不够就不能参加。" : ""
      }`}
      actions={
        <>
          <Button
            aria-disabled={sending || undefined}
            onClick={() => !sending && close()}
          >
            取消
          </Button>
          {short && !sending ? (
            <AddNoticesLink
              what={{ kind: "judge", id: shown?.activityId ?? "" }}
              count={(shown?.usable ?? 0) + (shown?.missing ?? 0)}
            >
              去小程序增加
            </AddNoticesLink>
          ) : (
            <Button
              ref={short ? standIn : undefined}
              variant="primary"
              aria-disabled={sending || undefined}
              onClick={() => !sending && request?.resolve(true)}
            >
              {sending ? "正在提交…" : `预留 ${need} 条并提交`}
            </Button>
          )}
        </>
      }
    >
      {short ? (
        <AddNoticesSteps
          missing={said.current}
          then="加够以后，这里会自动预留并提交。"
        >
          {lapsing > 0 && (
            <p>你可用的有 {formatCount(lapsing)} 条快到期了，这次用不上。</p>
          )}
        </AddNoticesSteps>
      ) : (
        <div className="grid gap-2 text-sm text-ink-2">
          <p>你有 {usable} 条能用。</p>
          <p className="text-xs text-ink-3">
            每条微通知能让社区私信你一次。没用上的，你结算以后或红包结束后恢复可用。
          </p>
        </div>
      )}
    </ConfirmDialog>
  );
}
