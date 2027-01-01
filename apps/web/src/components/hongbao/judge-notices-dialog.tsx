import { formatCount, judgeNoticesFit, MINI_PERMIT_MAX } from "@hb/contracts";
import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import {
  type JudgeNoticesRequest,
  judgeNoticesAtom,
} from "../../lib/judge-notices";
import {
  useJudgeNotices,
  useReminderNotices,
  watchWords,
} from "../../lib/notices";
import { openingLabel } from "../../lib/roster-time";
import { useSettledPress } from "../../lib/use-settled-press";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { Reveal } from "../ui/reveal";
import {
  AddNoticesLink,
  AddNoticesSteps,
  standIn,
} from "./notice-short-dialog";

/**
 * What the 红包 asks for as things stand: as its 409 said, then as the
 * server counts it again while some are missing and they add them in the
 * 小程序. Asked no more meanwhile (null: 微通知 was turned off, say), nothing
 * is missing.
 */
function useNow(request: JudgeNoticesRequest | null):
  | (Pick<JudgeNoticesRequest, "need" | "usable" | "missing" | "kept"> & {
      free: number;
      fit: number;
      able?: number;
    })
  | null {
  const asking = request !== null && request.missing > 0;
  const reminder = request?.reminder;
  const { data, dataUpdatedAt } = useJudgeNotices(
    request?.activityId ?? "",
    asking && !reminder,
  );
  const reminded = useReminderNotices(
    request?.activityId ?? "",
    reminder?.keys ?? [],
    asking && reminder !== undefined,
  );
  if (!request) return null;
  if (reminder) {
    // Not offered any more: tried again, it is told so.
    const view = reminded.data;
    if (!asking || !view || reminded.dataUpdatedAt < request.at)
      return { ...request, free: 0, fit: 0, able: reminder.able };
    const { next, need = request.need } = view;
    if (!next) return { ...request, missing: 0, free: 0, fit: 0 };
    const usable = next.reserved + next.fit;
    return {
      need,
      kept: next.reserved,
      usable,
      missing: Math.max(0, need - usable),
      free: next.free,
      fit: next.fit,
      able: view.able ?? 0,
    };
  }
  // Counted before this was answered: the answer is the newer word.
  if (!asking || !data || dataUpdatedAt < request.at)
    return { ...request, free: 0, fit: 0 };
  if (request.kept !== undefined) {
    const { next } = data;
    if (!next) return { ...request, missing: 0, free: 0, fit: 0 };
    const fit = judgeNoticesFit(next, request.need);
    const usable = next.reserved + fit;
    return {
      ...request,
      kept: next.reserved,
      usable,
      missing: Math.max(0, request.need - usable),
      free: next.free,
      fit,
    };
  }
  return data.judgeNotices ?? { ...request, missing: 0, free: 0, fit: 0 };
}

/** The reminders about to be on: the first ones, and how many more. */
const LISTED = 5;
function ReminderList({
  list,
}: {
  list: NonNullable<JudgeNoticesRequest["reminder"]>["list"];
}) {
  return (
    <ul className="grid gap-1 text-sm">
      {list.slice(0, LISTED).map(({ title, at }) => (
        <li
          key={`${at} ${title}`}
          className="flex items-baseline justify-between gap-3"
        >
          <span className="min-w-0 text-ink [overflow-wrap:anywhere]">
            {title}
          </span>
          <time
            dateTime={new Date(at).toISOString()}
            className="shrink-0 text-ink-3 tabular-nums"
          >
            {openingLabel(at)}
          </time>
        </li>
      ))}
      {list.length > LISTED && (
        <li className="text-ink-3">
          还有 {formatCount(list.length - LISTED)} 条
        </li>
      )}
    </ul>
  );
}

/**
 * 判定器微通知 (docs/judge-wake-design.md §4): before the first submission to
 * a 红包 whose 判定器 calls people back, how many are set aside and why.
 * With enough, one press sets them aside and submits; too few, the way to
 * add them, as 红包广场's dialog shows it, and it submits by itself once
 * there are enough. Closed, nothing is submitted. Asked for by the 附带网页
 * (hb.reserve()), or for a reminder it turns on (hb.remind()), the same
 * without a submission. A click beside it, on that
 * page say, does not close it (2026-12-29: closed so again and again, never
 * read): it wants one of its two answers.
 */
export function JudgeNoticesDialog() {
  const request = useAtomValue(judgeNoticesAtom);
  // Closing, it keeps showing what it showed as it fades.
  const last = useRef(request);
  if (request) last.current = request;
  const shown = request ?? last.current;
  const now = useNow(request);
  const left = now?.missing ?? 0;
  // The count said, kept as it was while it is on its way.
  const said = useRef(1);
  if (left > 0) said.current = left;
  // Of their 可用, not of those set aside for this 红包 already.
  const lapsing = Math.max(0, (now?.free ?? 0) - (now?.fit ?? 0));
  const enough = request !== null && request.missing > 0 && left <= 0;
  useEffect(() => {
    if (enough) request?.resolve(true);
  }, [enough, request]);
  const short = (shown?.missing ?? 0) > 0;
  const sending = shown?.agreed === true;
  const reading = shown?.reading === true;
  /** hb.reserve(): how many there are already; nothing is submitted. */
  const kept = shown?.kept;
  const alone = kept !== undefined;
  const reminder = shown?.reminder;
  // One more turned on, or one more missing, since it was asked.
  const wanted = now?.need ?? shown?.need ?? 0;
  // Some are set aside already: these come on top.
  const set = kept ? "再预留" : "预留";
  const need = formatCount(wanted - (kept ?? 0));
  const [agree, settled] = useSettledPress(request !== null);
  // Of several reminders, as many as there are 微通知 for, the soonest first.
  const able = reminder && short && left > 0 ? (now?.able ?? 0) : 0;
  const ableSaid = useRef(1);
  if (able > 0) ableSaid.current = able;
  const usable = formatCount((shown?.usable ?? 0) - (kept ?? 0));
  const close = () => request?.resolve(false);
  return (
    <ConfirmDialog
      open={request !== null}
      onClose={close}
      // Agreed, the submission is on its way: it closes on its answer.
      busy={sending}
      firm
      title={`${reminder ? "打开提醒，" : ""}${
        short ? `还差 ${formatCount(said.current)}` : `${set} ${need}`
      } 条微通知`}
      text={
        reminder
          ? watchWords.remind(
              wanted,
              now?.kept ?? kept ?? 0,
              short
                ? {
                    free: Math.max(
                      0,
                      wanted - (now?.kept ?? kept ?? 0) - said.current,
                    ),
                    missing: said.current,
                  }
                : null,
            )
          : watchWords.judgeAsk(
              wanted,
              alone ? (now?.kept ?? kept) : undefined,
              short,
            )
      }
      error={sending ? null : shown?.error}
      actions={
        <>
          <Button
            aria-disabled={sending || undefined}
            onClick={() => !sending && close()}
          >
            先不要
          </Button>
          {short && !sending ? (
            <AddNoticesLink
              what={{ kind: "judge", id: shown?.activityId ?? "" }}
              // Those of theirs that will not last to it do not count here.
              count={
                reminder
                  ? Math.min(MINI_PERMIT_MAX, wanted + lapsing)
                  : wanted || 1
              }
            >
              去小程序增加
            </AddNoticesLink>
          ) : (
            <Button
              ref={short ? standIn : agree}
              variant="primary"
              // Read first: nothing to press yet, and it looks so.
              data-disabled={reading || undefined}
              {...(sending || reading
                ? { "aria-disabled": true }
                : settled(() => request?.resolve(true)))}
            >
              {alone
                ? sending
                  ? watchWords.saving
                  : reading
                    ? "正在读取…"
                    : `${set} ${need} 条${reminder ? "并打开" : ""}`
                : sending
                  ? "正在提交…"
                  : `预留 ${need} 条并提交`}
            </Button>
          )}
        </>
      }
    >
      {reminder && <ReminderList list={reminder.list} />}
      <Reveal show={able > 0}>
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-ink-2">
            现在够打开最近的 {formatCount(ableSaid.current)} 条
          </p>
          <Button
            ref={agree}
            size="sm"
            className="shrink-0"
            {...(sending
              ? { "aria-disabled": true }
              : settled(() => {
                  reminder?.first(able);
                  request?.resolve(true);
                }))}
          >
            先打开这 {formatCount(ableSaid.current)} 条
          </Button>
        </div>
      </Reveal>
      {short ? (
        <AddNoticesSteps
          missing={said.current}
          then={
            reminder
              ? "加够以后，这里会自动预留，打开提醒。"
              : `加够以后，这里会自动预留${alone ? "" : "并提交"}。`
          }
        >
          {lapsing > 0 && (
            <p>
              你可用的微通知里有 {formatCount(lapsing)} 条
              {reminder
                ? "在提醒发出前就会过期"
                : alone
                  ? "快过期了"
                  : "不到 7 天就会过期"}
              ，这次用不上。
            </p>
          )}
        </AddNoticesSteps>
      ) : (
        <div className="grid gap-2 text-sm text-ink-2">
          <p role="status">
            {reading ? "正在查你有几条可用…" : `你有 ${usable} 条可用。`}
          </p>
          <p className="text-xs text-ink-3">没用上的，红包结束后还能用。</p>
        </div>
      )}
    </ConfirmDialog>
  );
}
