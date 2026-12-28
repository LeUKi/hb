import {
  formatCount,
  forumMiniNoticeUrl,
  type MiniPermitFor,
} from "@hb/contracts";
import { useAtom } from "jotai";
import { ArrowUpRight } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { noticeShortAtom } from "../../lib/notice-short";
import {
  useOpeningWatch,
  useSetOpeningWatch,
  useSetSquareWatch,
  useSquareWatch,
  watchWords,
} from "../../lib/notices";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";

/** The link it takes the place of had the focus: the keyboard stays here. */
export const standIn = (button: HTMLButtonElement | null) => {
  if (document.activeElement === document.body) button?.focus();
};

/** The 小程序's page that adds 微通知, in a small window beside this one. */
export function AddNoticesLink({
  what,
  count,
  children,
}: {
  what: MiniPermitFor;
  /** To be set aside for it, in all. */
  count: number;
  children: ReactNode;
}) {
  return (
    <ButtonLink
      small
      size="md"
      variant="primary"
      href={forumMiniNoticeUrl(what, count)}
      className="gap-1.5"
    >
      {children}
      <ArrowUpRight aria-hidden="true" />
    </ButtonLink>
  );
}

/** How to add 微通知 in the 小程序, and what is done here after (`then`). */
export function AddNoticesSteps({
  missing = 1,
  then,
  children,
}: {
  missing?: number;
  then: string;
  /** Why those they have will not do. */
  children?: ReactNode;
}) {
  return (
    <div className="grid gap-2 text-sm text-ink-2">
      <ol className="grid list-decimal gap-1 pl-5">
        <li>打开社区的“红包”小程序，点“启动应用”。</li>
        <li>
          点“增加 1 条”，社区弹窗问你时，点同意
          {missing > 1 && `，加够 ${formatCount(missing)} 条`}。
        </li>
      </ol>
      <p>{then}</p>
      {children}
      <p className="text-xs text-ink-3">
        每条微通知能让社区私信你一次，30 天内有效。
      </p>
    </div>
  );
}

/**
 * Too few 微通知 for what was just pressed (docs/notification-design.md
 * §3.1): how to add them in the 社区小程序. It stays while they are there,
 * counts again as they add some, and with enough sets it and goes.
 */
export function NoticeShortDialog() {
  const [short, setShort] = useAtom(noticeShortAtom);
  // Closing, it keeps showing what it showed as it fades.
  const last = useRef(short);
  if (short) last.current = short;
  const activityId = (short ?? last.current)?.activityId ?? null;
  const wanted = (short ?? last.current)?.reserved ?? 1;
  const square = useSquareWatch(
    short !== null && activityId === null,
    "beside",
  );
  const opening = useOpeningWatch(
    activityId ?? "",
    short !== null && activityId !== null,
    "beside",
  );
  const saveSquare = useSetSquareWatch();
  const saveOpening = useSetOpeningWatch(activityId ?? "");
  const save = activityId === null ? saveSquare : saveOpening;
  const set = () =>
    activityId === null ? saveSquare.mutate(wanted) : saveOpening.mutate(true);
  const mine =
    activityId === null ? square.data?.squareWatch : opening.data?.openingWatch;
  // It opened meanwhile, or 微通知 was turned off: nothing to set.
  const gone = mine === null;
  const usable =
    (activityId === null
      ? square.data?.squareWatch?.free
      : opening.data?.openingWatch?.fit) ?? 0;
  const missing = wanted - (mine?.reserved ?? 0) - usable;
  const done = (mine?.reserved ?? 0) >= wanted;
  // The count said, kept as it was while what was added is set aside.
  const said = useRef(1);
  if (short && missing > 0) said.current = missing;
  const close = () => {
    setShort(null);
    save.reset();
  };
  const act = useRef({ set, close });
  act.current = { set, close };
  const { isPending, isError } = save;
  useEffect(() => {
    if (!short || isPending) return;
    if (done || gone) act.current.close();
    else if (missing <= 0 && !isError) act.current.set();
  }, [short, done, gone, missing, isPending, isError]);
  return (
    <ConfirmDialog
      open={short !== null}
      onClose={close}
      busy={isPending}
      title={`还差 ${formatCount(said.current)} 条微通知`}
      text={
        activityId === null
          ? "红包广场有新红包时，社区会私信你，每个新红包用 1\u00a0条。"
          : "这个红包开放时，社区会私信你，用 1\u00a0条。"
      }
      error={isError ? watchWords.failed : null}
      actions={
        <>
          <Button
            aria-disabled={isPending || undefined}
            onClick={() => !isPending && close()}
          >
            取消
          </Button>
          {isPending || (isError && missing <= 0) ? (
            <Button
              ref={standIn}
              variant="primary"
              aria-disabled={isPending || undefined}
              onClick={() => !isPending && set()}
            >
              {isPending ? watchWords.saving : "再试一次"}
            </Button>
          ) : (
            <AddNoticesLink
              what={
                activityId === null
                  ? { kind: "square" }
                  : { kind: "opening", id: activityId }
              }
              count={wanted}
            >
              打开小程序
            </AddNoticesLink>
          )}
        </>
      }
    >
      <AddNoticesSteps then="加好以后，这里会自动预留。">
        {mine && mine.free > usable && (
          <p>
            你可用的 {formatCount(mine.free)}{" "}
            条在红包开放前就会过期，这次用不上。
          </p>
        )}
      </AddNoticesSteps>
    </ConfirmDialog>
  );
}
