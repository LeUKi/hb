import type { TipCard, TipPaletteOption } from "@hb/contracts";
import { formatCount, formatWholeAmount } from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ActivityRequestError } from "../../lib/activities";
import { cn } from "../../lib/cn";
import type { SessionUser } from "../../lib/session";
import {
  type MyTips,
  previewOf,
  tipEmbedCode,
  useTipCardActions,
} from "../../lib/tips";
import { EmptyNote, PageSection, Panel } from "../page/page";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { CopyLabelButton } from "../ui/copy-button";
import { useArrivingRows } from "../ui/first-show";
import { ListItem, Reveal, Swap } from "../ui/reveal";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";
import { tipCardHeight } from "./embed";
import { TipCardView } from "./tip-card";

// 我的打赏's own 打赏卡 (docs/tip-design.md §7). Whoever comes back here is
// mostly after who tipped, further down: so only one or two cards in use
// show what they look like, more are a line each, three before 还有 N 张,
// and those stopped are one line until opened (2026-12-26).

/** In use, this many at most are shown with their previews. */
const WITH_PREVIEWS = 2;
/** Of a longer list, how many come before 还有 N 张. */
const FIRST = 3;

/**
 * A button that copies, and says so for a moment: the site's copy button
 * with words (sweep 2026-11-21 I5), words only, at the 打赏卡's size.
 */
export function CopyTextButton({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  return (
    <CopyLabelButton value={text} size="xs" icon={null}>
      {label}
    </CopyLabelButton>
  );
}

/**
 * A write on this page that did not go through, as 07 §1 words them: the
 * server's reason, or that the network or the service failed; never the
 * browser's own “Failed to fetch” (sweep 2026-11-21, E6).
 */
export function failedText(what: string, error: Error | null) {
  if (!error) return null;
  return error instanceof ActivityRequestError
    ? `${what}没有完成：${error.message}`
    : `${what}没有完成：网络或服务出了问题。可以再试一次。`;
}

/** Its style and palette (named as 红包站 serves them), what it shows. */
function cardSummary(card: TipCard, palettes: TipPaletteOption[]) {
  const palette = palettes.find((item) => item.id === card.palette);
  const parts = [
    [card.style === "simple" ? "简洁" : "标准", palette?.name]
      .filter(Boolean)
      .join(" · "),
  ];
  if (card.goal)
    parts.push(`目标 ${formatWholeAmount(card.goal.amountMinor)} LDC`);
  if (card.showRecent && card.showTop) parts.push("最近和总榜");
  else if (card.showRecent) parts.push("最近");
  else if (card.showTop) parts.push("总榜");
  return parts.join(" · ");
}

/** Where it is put, when its owner said so. */
export function linkText(card: TipCard) {
  if (card.link.kind === "profile") return "贴在我的个人页";
  if (card.link.kind === "topic") return `贴在帖子 ${card.link.topicId}`;
  return null;
}

const weekText = ({ week }: TipCard) =>
  `近 7 天 ${formatCount(week.count)} 次 · ${formatWholeAmount(week.amountMinor)} LDC`;

export function OwnCards({ user, data }: { user: SessionUser; data: MyTips }) {
  const active = data.cards.filter((card) => card.active);
  const stopped = data.cards.filter((card) => !card.active);
  const full = data.used >= data.limit;
  // More than one where PLUS was cancelled with more on than others may have.
  const toStop = data.used - data.limit + 1;
  // One the 站长 stopped is started again by the 站长 only.
  const startable = stopped.some((card) => !card.stoppedByAdmin);
  const actions = useTipCardActions(user.id);
  const list = useRef<HTMLDivElement>(null);
  // 停用 and 启用 move a card away with the button just pressed: the focus
  // that would fall to the top of the page stays with the cards. Looked at
  // once the card is drawn on its other side, however late that is.
  const [moved, setMoved] = useState<{ code: string; active: boolean }>();
  const arrived =
    moved !== undefined &&
    data.cards.some(
      (card) => card.code === moved.code && card.active === moved.active,
    );
  useEffect(() => {
    if (!arrived) return;
    setMoved(undefined);
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("[inert]"))
      list.current?.focus({ preventScroll: true });
  }, [arrived]);
  const move = (code: string, active: boolean) => ({
    onSuccess: () => setMoved({ code, active }),
  });
  const { stop, start } = actions;
  const failureOf = (code: string) =>
    stop.isError && stop.variables === code
      ? failedText("停用", stop.error)
      : start.isError && start.variables === code
        ? failedText("启用", start.error)
        : null;
  const buttons = (card: TipCard) => (
    <CardButtons
      card={card}
      user={user}
      full={full}
      busy={stop.isPending || start.isPending}
      moving={
        (stop.isPending && stop.variables === card.code) ||
        (start.isPending && start.variables === card.code)
      }
      onStop={() => stop.mutate(card.code, move(card.code, false))}
      onStart={() => start.mutate(card.code, move(card.code, true))}
    />
  );
  const failure = (card: TipCard) => (
    <Reveal show={failureOf(card.code) !== null}>
      <p role="alert" className="text-sm text-danger">
        {failureOf(card.code)}
      </p>
    </Reveal>
  );
  const line = (card: TipCard) => (
    <CardLine
      key={card.code}
      card={card}
      buttons={buttons(card)}
      failure={failure(card)}
    />
  );
  const previews = active.length <= WITH_PREVIEWS;
  // The first cards come up in turn (11-motion §2).
  const arriving = useArrivingRows();
  return (
    <PageSection
      title="打赏卡"
      // Why 新建打赏卡 and 启用 are grey.
      description={
        full
          ? `已经用满，停用${toStop === 1 ? "一" : ` ${toStop} `}张才能新建。`
          : undefined
      }
      action={
        <span className="shrink-0 text-sm text-ink-3">
          用了 {data.used} 张，最多 {data.limit} 张
        </span>
      }
    >
      {data.cards.length === 0 ? (
        <EmptyNote
          title="还没有打赏卡"
          text="建一张，贴到社区的帖子末尾或个人页的“关于我”里，看到的人点一下就能打赏你。"
        />
      ) : (
        <div
          ref={list}
          tabIndex={-1}
          className="flex flex-col gap-3 outline-none"
        >
          <Swap
            id={previews ? active.map((card) => card.code).join() : "lines"}
          >
            {active.length === 0 ? (
              <EmptyNote
                title="没有在用的打赏卡"
                text={
                  startable
                    ? "启用下面停用的，或者新建一张。"
                    : "可以新建一张。"
                }
              />
            ) : previews ? (
              // Two columns only where each has room for a card at its
              // narrowest (288 + the panel's 32): no sideways scroll.
              <div
                className={cn(
                  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3",
                  arriving,
                )}
              >
                {active.map((card) => (
                  <PreviewedCard
                    key={card.code}
                    card={card}
                    user={user}
                    palettes={data.palettes}
                    buttons={buttons(card)}
                    failure={failure(card)}
                  />
                ))}
              </div>
            ) : (
              <CardLines cards={active} line={line} arriving={arriving} />
            )}
          </Swap>
          <Reveal show={stopped.length > 0}>
            <Panel className="flex flex-col p-1.5">
              <Folded
                label={`已停用 ${stopped.length} 张`}
                // Nothing else to see, or why one would not start.
                open={
                  active.length === 0 ||
                  stopped.some((card) => failureOf(card.code) !== null)
                }
              >
                <ul className="flex flex-col gap-0.5">
                  <AnimatePresence initial={false}>
                    {stopped.map(line)}
                  </AnimatePresence>
                </ul>
              </Folded>
            </Panel>
          </Reveal>
        </div>
      )}
    </PageSection>
  );
}

/** Three or more in use: a line each, the first few before 还有 N 张. */
function CardLines({
  cards,
  line,
  arriving,
}: {
  cards: TipCard[];
  line: (card: TipCard) => ReactNode;
  arriving?: string;
}) {
  const [all, setAll] = useState(false);
  const rest = useId();
  const more = cards.length - FIRST;
  return (
    <Panel className="flex flex-col gap-0.5 p-1.5">
      <ul className={cn("flex flex-col gap-0.5", arriving)}>
        <AnimatePresence initial={false}>
          {cards.slice(0, FIRST).map(line)}
        </AnimatePresence>
      </ul>
      <Reveal show={all && more > 0}>
        <ul id={rest} className="flex flex-col gap-0.5">
          <AnimatePresence initial={false}>
            {cards.slice(FIRST).map(line)}
          </AnimatePresence>
        </ul>
      </Reveal>
      {more > 0 && (
        <FoldButton
          open={all}
          controls={rest}
          onClick={() => setAll((value) => !value)}
        >
          {all ? "收起" : `还有 ${more} 张`}
        </FoldButton>
      )}
    </Panel>
  );
}

/** One line that opens what is under it; `open` as it is first shown. */
function Folded({
  label,
  open: opens,
  children,
}: {
  label: string;
  open: boolean;
  children: ReactNode;
}) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? opens;
  const body = useId();
  return (
    <>
      <FoldButton open={open} controls={body} onClick={() => setChosen(!open)}>
        {label}
      </FoldButton>
      <Reveal show={open}>
        <div id={body}>{children}</div>
      </Reveal>
    </>
  );
}

function FoldButton({
  open,
  controls,
  onClick,
  children,
}: {
  open: boolean;
  controls: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Squircle radius={radius.row}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? controls : undefined}
        onClick={onClick}
        className="press flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm text-ink-2 hover:bg-fill-2"
      >
        {children}
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-ink-3 transition-transform duration-200",
            open && "rotate-180",
          )}
        />
      </button>
    </Squircle>
  );
}

function CardLine({
  card,
  buttons,
  failure,
}: {
  card: TipCard;
  buttons: ReactNode;
  failure: ReactNode;
}) {
  return (
    <ListItem>
      <div className="flex flex-col gap-1.5 p-3">
        <div className="flex flex-col gap-2 @wide/window:flex-row @wide/window:items-center @wide/window:justify-between @wide/window:gap-4">
          <div className="grid min-w-0 gap-0.5 text-sm text-ink-2">
            <CardName card={card} />
            <span className="tabular-nums">{weekText(card)}</span>
            {card.stopReason && <span>站长说：{card.stopReason}</span>}
          </div>
          {buttons}
        </div>
        {failure}
      </div>
    </ListItem>
  );
}

function CardName({ card }: { card: TipCard }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <b className="text-base font-medium text-ink [overflow-wrap:anywhere]">
        {card.name}
      </b>
      {card.stoppedByAdmin && <StatusChip tone="neutral">站长停用</StatusChip>}
    </span>
  );
}

/** One of one or two in use: all about it, its buttons, then how it looks. */
function PreviewedCard({
  card,
  user,
  palettes,
  buttons,
  failure,
}: {
  card: TipCard;
  user: SessionUser;
  palettes: TipPaletteOption[];
  buttons: ReactNode;
  failure: ReactNode;
}) {
  return (
    // A column, so the line saying why 停用 did not go through opens in
    // place (Reveal).
    <Panel className="flex flex-col gap-3 p-4">
      <div className="grid gap-0.5 text-sm text-ink-2">
        <CardName card={card} />
        <span>{cardSummary(card, palettes)}</span>
        {card.link.kind === "topic" ? (
          <a
            href={card.link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-fit items-center gap-0.5 underline-offset-2 hover:underline"
          >
            {linkText(card)}
            <ArrowUpRight
              className="size-3.5 shrink-0 text-ink-3"
              aria-hidden="true"
            />
          </a>
        ) : (
          linkText(card) && <span>{linkText(card)}</span>
        )}
        <span className="tabular-nums">{weekText(card)}</span>
      </div>
      {buttons}
      {failure}
      <div className="overflow-x-auto">
        <TipCardView
          card={previewOf(card, ownerOf(user), false)}
          viewer={null}
        />
      </div>
    </Panel>
  );
}

const ownerOf = (user: SessionUser) => ({
  username: user.username,
  displayName: user.displayName,
  avatarUrl: user.avatarUrl ?? null,
});

function CardButtons({
  card,
  user,
  full,
  busy,
  moving,
  onStop,
  onStart,
}: {
  card: TipCard;
  user: SessionUser;
  /** As many in use as one may have: 启用 is grey. */
  full: boolean;
  /** A 停用 or 启用 is on its way (this card's or another's). */
  busy: boolean;
  /** This card's. */
  moving: boolean;
  onStop: () => void;
  onStart: () => void;
}) {
  const navigate = useNavigate();
  return (
    // biome-ignore lint/a11y/useSemanticElements: buttons, not a form's fields
    <div
      role="group"
      aria-label={card.name}
      className="flex shrink-0 flex-wrap gap-2"
    >
      {card.active && (
        <CopyTextButton
          label="复制嵌入代码"
          text={tipEmbedCode(
            card.code,
            user.displayName,
            tipCardHeight(previewOf(card, ownerOf(user))),
            "forum",
          )}
        />
      )}
      <ButtonLink
        href={`/tips/${card.code}`}
        onGo={() =>
          void navigate({ to: "/tips/$code", params: { code: card.code } })
        }
        variant="secondary"
        size="xs"
      >
        编辑
      </ButtonLink>
      {card.active ? (
        <Button
          size="xs"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onStop();
          }}
        >
          {moving ? "正在停用…" : "停用"}
        </Button>
      ) : !card.stoppedByAdmin ? (
        <Button
          size="xs"
          aria-disabled={busy || full || undefined}
          data-disabled={full || undefined}
          onClick={() => {
            if (!busy && !full) onStart();
          }}
        >
          {moving ? "正在启用…" : "启用"}
        </Button>
      ) : null}
    </div>
  );
}
