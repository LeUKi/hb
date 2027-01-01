import {
  formatCount,
  forumMiniNoticeUrl,
  MINI_SQUARE_MAX,
  type MiniPool,
  type MiniReservedFor,
  type MyReminder,
  NOTICE_GROUPS,
  NOTICE_SWITCHES,
  type NoticeCategory,
  type NoticeGroup,
  type NoticeSettingsView,
} from "@hb/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Info } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { activityCode } from "../../lib/activity-route";
import { cn } from "../../lib/cn";
import { focusLost } from "../../lib/focus";
import {
  useNoticeSettings,
  useReleaseNotices,
  useSetNoticeSwitch,
  useSetReminder,
  useSetSquareWatch,
  useSquareWatch,
  watchWords,
} from "../../lib/notices";
import {
  agoLabel,
  clockLabel,
  fullTime,
  openingLabel,
} from "../../lib/roster-time";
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
import { ListItem, Reveal, RevealInline } from "../ui/reveal";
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
      {settings.data && (
        <Notifications
          view={settings.data}
          // The one asked for as it was saved will do.
          onChanged={() => settings.refetch({ cancelRefetch: false })}
        />
      )}
    </PageLoad>
  );
}

/** After the 红包's name: what of it is told with one of these. */
const toldOf = {
  opening: "开放",
  draw: "开奖中了",
  judge: "有新消息时通知",
} satisfies Record<Exclude<MiniReservedFor["kind"], "square">, string>;

/** What is told with one of these, by the 红包's name, which leads to it. */
function ReservedName({ for: what, title }: MiniPool["reserved"][number]) {
  if (what.kind === "square") return "红包广场有新红包";
  if (!title) return `红包${toldOf[what.kind]}`;
  return (
    <>
      <Link
        to="/🧧/$code"
        params={{ code: activityCode(what.id) }}
        className="rounded-[4px] underline decoration-line-strong underline-offset-4 hover:decoration-current"
      >
        {`“${title}”`}
      </Link>
      {toldOf[what.kind]}
    </>
  );
}

/** 微通知 (§3.1): how many, and each thing some are set aside for. */
function Pool({
  pool,
  reminders,
  onChanged,
}: {
  pool: MiniPool;
  /** Those turned on, each told with one set aside for its 红包. */
  reminders: MyReminder[];
  /** Read again, what was just set aside counted in. */
  onChanged: () => Promise<unknown>;
}) {
  const release = useReleaseNotices();
  // 红包广场 is there to be added to as on /square, with none set aside too;
  // null: not for this viewer, and what is set aside can only be called off.
  const watch = useSquareWatch(true, "back").data?.squareWatch ?? null;
  const save = useSetSquareWatch();
  const kept =
    pool.reserved?.find(({ for: what }) => what.kind === "square")?.count ?? 0;
  // Set before 微通知, it is told once as it is.
  const once = watch?.watching && !watch.reserved;
  const reserved: MiniPool["reserved"] = [
    ...(watch && !once && !kept
      ? [{ for: { kind: "square" as const }, count: 0, title: null }]
      : []),
    ...(pool.reserved ?? []),
  ];
  const remindersOf = (what: MiniReservedFor) =>
    what.kind === "judge"
      ? reminders.filter((one) => one.activityId === what.id).length
      : 0;
  // Until the counts here have it too.
  const [adding, setAdding] = useState(false);
  const busy = release.isPending || adding;
  const addSquare = async () => {
    if (busy) return;
    release.reset();
    setAdding(true);
    try {
      await save.mutateAsync(kept ? "more" : 1);
      await onChanged();
    } catch {
      // Said under the rows.
    } finally {
      setAdding(false);
    }
  };
  // A row goes with its 取消预留, or that button alone: the keyboard moves on
  // to the way to add.
  const add = useRef<HTMLAnchorElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const answered = release.data;
  const square = release.variables?.kind === "square";
  useEffect(() => {
    if (answered && focusLost())
      ((square && more.current) || add.current)?.focus({ preventScroll: true });
  }, [answered, square]);
  return (
    <PageSection
      title="微通知"
      description="每条能让社区私信你一次，30 天内有效。红包开放、红包广场有新红包、参加的红包有新消息，只用微通知；限时开奖中了先用微通知，其他事发邮件。"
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
                  <div
                    className={cn(
                      "flex min-h-9 items-center gap-x-3",
                      // Its two buttons go under the words on a phone.
                      item.for.kind === "square" &&
                        "flex-wrap gap-y-1.5 py-1 @wide/window:py-0",
                    )}
                  >
                    <span className="min-w-0 flex-1 text-sm text-ink [overflow-wrap:anywhere]">
                      <ReservedName {...item} />
                    </span>
                    {item.count > 0 && (
                      <span className="shrink-0 text-sm text-ink-2 tabular-nums">
                        {formatCount(item.count)} 条
                      </span>
                    )}
                    <span
                      className={cn(
                        "flex shrink-0 items-center gap-2",
                        item.for.kind === "square" &&
                          watch &&
                          "basis-full @wide/window:basis-auto",
                      )}
                    >
                      {item.for.kind === "square" && watch && (
                        <RevealInline show={kept < MINI_SQUARE_MAX}>
                          <Button
                            ref={more}
                            size="xs"
                            variant="secondary"
                            aria-disabled={busy || undefined}
                            onClick={() => void addSquare()}
                          >
                            {adding
                              ? watchWords.saving
                              : kept
                                ? watchWords.squareMore
                                : watchWords.square}
                          </Button>
                        </RevealInline>
                      )}
                      <RevealInline show={item.count > 0}>
                        <Button
                          size="xs"
                          variant="quiet"
                          aria-disabled={busy || undefined}
                          onClick={() => {
                            if (busy) return;
                            save.reset();
                            release.mutate(item.for);
                          }}
                        >
                          {release.isPending &&
                          JSON.stringify(release.variables) ===
                            JSON.stringify(item.for)
                            ? watchWords.releasing
                            : watchWords.release}
                        </Button>
                      </RevealInline>
                    </span>
                  </div>
                  <Reveal show={remindersOf(item.for) > 0}>
                    <p className="pb-1 text-xs text-ink-3">
                      下面打开的 {formatCount(remindersOf(item.for))}{" "}
                      条提醒也用这些微通知，取消预留会一起关掉提醒。
                    </p>
                  </Reveal>
                  {item.for.kind === "square" && watch && (
                    // Why 再加 1 条 is not there.
                    <Reveal show={kept >= MINI_SQUARE_MAX}>
                      <p className="pb-1 text-xs text-ink-3">
                        {watchWords.squareMost}
                      </p>
                    </Reveal>
                  )}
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
        <WatchResult save={save} off={false} now={kept} />
      </Panel>
    </PageSection>
  );
}

/** Reminders shown before 展开全部: a 玩法 may have one for each round. */
const FOLDED = 5;

const reminderId = ({ activityId, key }: MyReminder) => `${activityId} ${key}`;

/**
 * The reminders of 红包 they turned on (docs/judge-hooks-design.md §5), each
 * to turn off here. One turned off stays, to turn on again, until the page
 * is left.
 */
function Reminders({ list }: { list: MyReminder[] }) {
  const save = useSetReminder();
  const [known, setKnown] = useState(list);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState(false);
  const moreId = useId();
  const here = new Set(list.map(reminderId));
  const shown = [
    ...list,
    ...known.filter((one) => {
      const id = reminderId(one);
      return off.has(id) && !here.has(id);
    }),
  ].sort((a, b) => a.at - b.at || (reminderId(a) < reminderId(b) ? -1 : 1));
  if (shown.length === 0) return null;
  const mark = (id: string, inIt: boolean) => (set: ReadonlySet<string>) => {
    const next = new Set(set);
    if (inIt) next.add(id);
    else next.delete(id);
    return next;
  };
  const press = (one: MyReminder, on: boolean) => {
    const id = reminderId(one);
    setKnown(shown);
    setOff(mark(id, !on));
    setFailed(mark(id, false));
    save
      .mutateAsync({ activityId: one.activityId, key: one.key, on })
      .catch(() => {
        setOff(mark(id, on));
        setFailed(mark(id, true));
      });
  };
  const row = (one: MyReminder) => {
    const id = reminderId(one);
    return (
      <Switch
        key={id}
        checked={!off.has(id)}
        onChange={(on) => press(one, on)}
        label={one.title}
        description={
          failed.has(id) ? (
            "没有保存，请稍后再试。"
          ) : (
            <>
              <time dateTime={new Date(one.at).toISOString()}>
                {openingLabel(one.at)}
              </time>
              {" · "}
              <Link
                to="/🧧/$code"
                params={{ code: activityCode(one.activityId) }}
                className="rounded-[4px] underline decoration-line-strong underline-offset-4 hover:decoration-current"
              >
                {one.hongbao}
              </Link>
            </>
          )
        }
      />
    );
  };
  const folds = shown.length > FOLDED;
  return (
    <PageSection
      id="reminders"
      title="打开的提醒"
      description="你在附带网页里打开的，到时间私信你，每条用 1 条为这个红包预留的微通知。"
    >
      <Panel className="grid p-5">
        <div className="grid gap-4">{shown.slice(0, FOLDED).map(row)}</div>
        {folds && (
          <Reveal show={expanded}>
            <div id={moreId} className="grid gap-4 pt-4">
              {shown.slice(FOLDED).map(row)}
            </div>
          </Reveal>
        )}
      </Panel>
      {folds && (
        <Button
          variant="quiet"
          size="sm"
          className="justify-self-center"
          aria-expanded={expanded}
          aria-controls={moreId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "收起" : `展开全部 ${formatCount(shown.length)} 条`}
        </Button>
      )}
    </PageSection>
  );
}

function Notifications({
  view,
  onChanged,
}: {
  view: NoticeSettingsView;
  onChanged: () => Promise<unknown>;
}) {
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
            ? "和你有关的事，红包站会通过社区私信告诉你，私信不能回复。用邮件发的，标题以【邮件】开头，从站长的账号发出；用微通知发的，标题以【微应用】开头，由社区直接发。"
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
      {view.mini && (
        <Pool
          pool={view.mini}
          reminders={view.reminders}
          onChanged={onChanged}
        />
      )}
      {view.mini && <Reminders list={view.reminders} />}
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
      {/* 微通知 only: nowhere to set them while those are off. */}
      {view.mini && view.availability !== "owner" && (
        <p className="px-1 text-sm text-ink-3">
          红包开放和红包广场的通知另外设置：在红包页点“{watchWords.opening}
          ”，在红包广场点“{watchWords.square}”。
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
