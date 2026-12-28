import {
  formatCount,
  forumMiniNoticeUrl,
  type MiniPool,
  NOTICE_GROUPS,
  NOTICE_SWITCHES,
  type NoticeCategory,
  type NoticeGroup,
  type NoticeSettingsView,
} from "@hb/contracts";
import { ArrowUpRight, Info } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { focusLost } from "../../lib/focus";
import {
  useNoticeSettings,
  useReleaseNotices,
  useSetNoticeSwitch,
  watchWords,
} from "../../lib/notices";
import { agoLabel, clockLabel, fullTime } from "../../lib/roster-time";
import { WatchResult } from "../hongbao/watch-result";
import {
  Callout,
  EmptyNote,
  Facts,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import { PageLoad, queryLoad } from "../page/page-state";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { Switch } from "../ui/field";
import { MorphLabel } from "../ui/morph-label";
import { ListItem, Reveal } from "../ui/reveal";
import { StatusChip } from "../ui/status-chip";

/**
 * /notifications 私信通知 (docs/notification-design.md §4): what the
 * 社区's private messages tell you of, kind by kind, your 微通知 and what
 * they are set aside for, and what was sent to you in the last 30 days.
 */
export function NotificationsView() {
  const settings = useNoticeSettings();
  return (
    <PageLoad load={queryLoad(settings)}>
      {settings.data && <Notifications view={settings.data} />}
    </PageLoad>
  );
}

/** What is told with one of these, by the 红包's name. */
function reservedName({ for: what, title }: MiniPool["reserved"][number]) {
  if (what.kind === "square") return "红包广场有新红包";
  const name = title ? `“${title}”` : "红包";
  return what.kind === "opening" ? `${name}开放` : `${name}开奖中了`;
}

/** 微通知 (§3.1): how many, and each thing some are set aside for. */
function Pool({ pool }: { pool: MiniPool }) {
  const release = useReleaseNotices();
  const reserved = pool.reserved ?? [];
  // A row goes with its 取消预留: the keyboard moves on to the way to add.
  const add = useRef<HTMLAnchorElement>(null);
  const answered = release.data;
  useEffect(() => {
    if (answered && focusLost()) add.current?.focus({ preventScroll: true });
  }, [answered]);
  return (
    <PageSection
      title="微通知"
      description="每条能让社区私信你一次，30 天内有效。红包开放和红包广场有新红包只用微通知，限时开奖中了先用微通知，其他事发邮件。"
      action={
        <ButtonLink
          ref={add}
          small
          href={forumMiniNoticeUrl({ kind: "any" }, pool.free + 1)}
          className="gap-1.5"
        >
          增加
          <ArrowUpRight aria-hidden="true" />
        </ButtonLink>
      }
    >
      <Panel className="flex flex-col gap-4 p-5">
        <Facts
          className="@wide/window:grid-cols-3"
          items={[
            { label: "可用", value: `${formatCount(pool.free)} 条` },
            {
              label: "已预留",
              value: `${formatCount(pool.ready - pool.free)} 条`,
            },
            {
              label: "最早到期",
              value: pool.soonest === null ? "—" : clockLabel(pool.soonest),
            },
          ]}
        />
        <Reveal show={reserved.length > 0}>
          <ul className="flex flex-col gap-1 border-t border-line pt-3">
            <AnimatePresence initial={false}>
              {reserved.map((item) => (
                <ListItem key={JSON.stringify(item.for)}>
                  <div className="flex min-h-9 items-center gap-3">
                    <span className="min-w-0 flex-1 text-sm text-ink [overflow-wrap:anywhere]">
                      {reservedName(item)}
                    </span>
                    <span className="shrink-0 text-sm text-ink-2 tabular-nums">
                      {formatCount(item.count)} 条
                    </span>
                    <Button
                      size="xs"
                      variant="quiet"
                      aria-disabled={release.isPending || undefined}
                      onClick={() =>
                        !release.isPending && release.mutate(item.for)
                      }
                    >
                      {release.isPending &&
                      JSON.stringify(release.variables) ===
                        JSON.stringify(item.for)
                        ? watchWords.releasing
                        : watchWords.release}
                    </Button>
                  </div>
                </ListItem>
              ))}
            </AnimatePresence>
          </ul>
        </Reveal>
        <Reveal show={reserved.some((item) => item.for.kind !== "square")}>
          <p className="text-xs text-ink-3">
            为某个红包预留的，没用上会自动恢复可用。
          </p>
        </Reveal>
        <WatchResult save={release} off />
      </Panel>
    </PageSection>
  );
}

function Notifications({ view }: { view: NoticeSettingsView }) {
  const save = useSetNoticeSwitch();
  // Each switch keeps word of its own: one pressed after it says nothing
  // of whether this one was saved.
  const [failed, setFailed] = useState<readonly NoticeCategory[]>([]);
  const press = (category: NoticeCategory, enabled: boolean) => {
    const others = (list: readonly NoticeCategory[]) =>
      list.filter((item) => item !== category);
    setFailed(others);
    // Saved one after another: the last to answer is the latest press.
    save.mutateAsync({ category, enabled }).then(
      () => setFailed(others),
      () => setFailed((list) => [...others(list), category]),
    );
  };
  const shown = (group: NoticeGroup) =>
    group === "judge"
      ? view.groups.judge
      : group === "points"
        ? view.groups.points
        : true;
  return (
    <Page>
      <PageHeader
        title="私信通知"
        description={
          view.mini
            ? "和你有关的事，红包站会通过社区私信告诉你，私信不能回复。邮件转成的标题以【邮件】开头，从站长的账号发出；微通知的标题以【微应用】开头，社区直接发。"
            : "和你有关的事，红包站会通过社区私信告诉你。私信标题以【邮件】开头，从站长的账号发出，不能回复。"
        }
      />
      {view.availability === "owner" && (
        <Callout icon={Info}>
          站长收不到邮件转成的私信：社区不能自己给自己发。
          {view.mini
            ? "微通知可以收到。"
            : "微通知可以收到，要先在“网站管理”的设置里开放。"}
        </Callout>
      )}
      {view.availability === "no_email" && (
        <Callout icon={Info}>
          本站还没有你的隐私邮箱，在网站上用 LINUX DO 登录一次就有了。
        </Callout>
      )}
      {view.mini && <Pool pool={view.mini} />}
      {view.availability !== "owner" &&
        NOTICE_GROUPS.filter((group) => shown(group.id)).map((group) => (
          <PageSection key={group.id} title={group.title}>
            <Panel className="grid gap-4 p-5">
              {NOTICE_SWITCHES.filter((item) => item.group === group.id).map(
                (item) => (
                  <Switch
                    key={item.id}
                    checked={view.switches[item.id]}
                    disabled={view.availability !== "ok"}
                    onChange={(enabled) => press(item.id, enabled)}
                    label={item.title}
                    description={
                      <MorphLabel fit={false}>
                        {failed.includes(item.id)
                          ? "没有保存，请稍后再试。"
                          : item.hint}
                      </MorphLabel>
                    }
                  />
                ),
              )}
            </Panel>
          </PageSection>
        ))}
      {view.availability !== "owner" && (
        <p className="px-1 text-sm text-ink-3">
          红包上的“{watchWords.opening}”和红包广场上的“{watchWords.square}
          ”在那两处设置，这里没有开关。
        </p>
      )}
      {(view.availability !== "owner" || view.recent.length > 0) && (
        <PageSection title="最近发给你的">
          {view.recent.length ? (
            <Panel as="ul">
              {view.recent.map((item) => {
                const at = Date.parse(item.createdAt);
                return (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-3 px-5 py-3"
                  >
                    <span className="min-w-0 text-sm text-ink">
                      {item.subject.replace(/^红包站：/u, "")}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {item.status !== "sent" && (
                        <StatusChip
                          tone={item.status === "failed" ? "danger" : "neutral"}
                        >
                          {item.status === "failed" ? "发送失败" : "发送中"}
                        </StatusChip>
                      )}
                      <time
                        dateTime={item.createdAt}
                        title={fullTime(at)}
                        className="text-xs text-ink-3 tabular-nums"
                      >
                        {agoLabel(at)}
                      </time>
                    </span>
                  </li>
                );
              })}
            </Panel>
          ) : (
            <EmptyNote title="30 天里还没有发给你的私信" />
          )}
        </PageSection>
      )}
    </Page>
  );
}
