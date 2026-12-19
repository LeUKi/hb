import { levelsText, scopeSentence } from "@hb/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useEffect, useRef } from "react";
import { activityKeys, type PublicActivityDetail } from "../../lib/activities";
import { getLoginHref } from "../../lib/auth";
import { scopeNoticeAtom } from "../../lib/claim-scope";
import { haptic } from "../../lib/haptics";
import { useSessionUser } from "../../lib/session";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";

/**
 * 领取范围 (docs/claim-scope-design.md §5): pressed by someone outside it,
 * the 红包 says who may — its 等级 and its people, by name — and where the
 * viewer stands. Someone on its 黑名单 is told only that, whatever the range
 * says (docs/claim-blocklist-design.md §3).
 */
export function ScopeDialog() {
  const [notice, setNotice] = useAtom(scopeNoticeAtom);
  const queryClient = useQueryClient();
  const user = useSessionUser();
  const read = notice
    ? queryClient.getQueryData<PublicActivityDetail>(
        activityKeys.public(notice.activityId, user?.id ?? null),
      )?.activity
    : undefined;
  const open =
    notice !== null && (notice.blocked === true || Boolean(read?.scope));
  // Closing, it keeps showing what it showed as it fades.
  const last = useRef<{ read: typeof read; blocked: boolean }>({
    read,
    blocked: false,
  });
  if (open) last.current = { read, blocked: notice.blocked === true };
  const { read: shown, blocked } = last.current;
  const scope = blocked ? undefined : shown?.scope;
  const draw = shown?.reward?.mode === "timed_draw";
  const verb = draw ? "报名" : "领";
  const close = () => setNotice(null);
  // Felt as it opens: the press was turned away (震动反馈).
  useEffect(() => {
    if (open) haptic("warning");
  }, [open]);
  const level = user?.trustLevel ?? null;
  // The level is read at sign-in only: the day it was read, said plainly.
  const seen = user?.profileSeenAt ? new Date(user.profileSeenAt) : null;
  const you = !scope
    ? ""
    : scope.levels
      ? level === null || seen === null
        ? "本站还没有你的等级。重新登录可以刷新个人资料，包括等级。"
        : `本站记的是你 ${seen.getMonth() + 1}月${seen.getDate()}日登录时的等级：Lv${level}。重新登录可以刷新个人资料，包括等级。`
      : `你是 @${user?.username ?? ""}，不在里面。`;
  return (
    <ConfirmDialog
      open={open}
      onClose={close}
      title={blocked ? `你不能${verb}这个红包` : `这个红包只有部分人能${verb}`}
      text={
        blocked
          ? `你（@${user?.username ?? ""}）在这个红包的黑名单里。黑名单由红包作者设置。`
          : scope
            ? scopeSentence(scope, verb)
            : ""
      }
      actions={
        <>
          {scope?.levels && (
            <Button
              onClick={() => {
                const { pathname, search, hash } = window.location;
                window.location.assign(
                  getLoginHref(`${pathname}${search}${hash}`),
                );
              }}
            >
              重新登录
            </Button>
          )}
          <Button variant="primary" onClick={close}>
            知道了
          </Button>
        </>
      }
    >
      {scope && (
        <div className="grid gap-3">
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            {scope.levels && (
              <div className="contents">
                <dt className="text-ink-3">信任等级</dt>
                <dd className="text-ink">{levelsText(scope.levels)}</dd>
              </div>
            )}
            {scope.users && scope.users.length > 0 && (
              <div className="contents">
                <dt className="text-ink-3">指定的人</dt>
                <dd className="flex max-h-40 flex-wrap gap-x-3 gap-y-1.5 overflow-y-auto">
                  {scope.users.map((person) => (
                    <span
                      key={person.username}
                      className="inline-flex items-center gap-1.5 text-ink"
                    >
                      <Avatar
                        name={person.displayName ?? person.username}
                        src={person.avatarUrl ?? null}
                        size={18}
                      />
                      @{person.username}
                    </span>
                  ))}
                </dd>
              </div>
            )}
          </dl>
          <p className="text-xs text-ink-3">{you}</p>
        </div>
      )}
    </ConfirmDialog>
  );
}
