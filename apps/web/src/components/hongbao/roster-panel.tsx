import { formatCount } from "@hb/contracts";
import { X } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import {
  fuzzyLabels,
  type HongbaoActivity,
  type PublicView,
  type RosterRow,
  sealedNow,
} from "../../lib/hongbao";
import type { useChallengers } from "../../lib/judge";
import { pointsSenderWords } from "../../lib/points-words";
import type { useRosterList } from "../../lib/roster";
import { clockLabel } from "../../lib/roster-time";
import { amountText } from "../../lib/units";
import { useQueryLazyList } from "../page/lazy-list";
import { readFailed } from "../page/page-state";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Segmented } from "../ui/field";
import { useArrivingRows } from "../ui/first-show";
import { Swap } from "../ui/reveal";
import { RevealToggle } from "./password-text";
import { ownCounts } from "./payout-line";
import {
  amountColumn,
  ChallengerList,
  OwnRow,
  RosterHeader,
  type RosterKind,
  RosterList,
  RosterRetry,
  RosterSkeleton,
  type RowDetail,
} from "./roster";
import type { HongbaoData } from "./use-hongbao";

// 名单弹窗's content: the 红包 named at the top so a screenshot explains
// itself, then the list as a compact table. The 红包 page's dialog
// (roster-dialog.tsx) adds 代码判定's 挑战 and 开奖证明; the forum's mini
// app reads the lists through the forum (docs/mini-app-design.md §7).

/** The context a screenshot needs: how much was taken, and when it opened. */
function metaLine(activity: HongbaoActivity, view: PublicView) {
  const parts: string[] = [];
  const { draw, quantity } = view;
  if (draw) {
    if (draw.registered === null) parts.push("名额不公开");
    else
      parts.push(
        `报名 ${formatCount(draw.registered)} 人`,
        draw.winners === null
          ? `抽 ${formatCount(activity.shares)} 人`
          : `${formatCount(draw.winners)} 人中奖`,
      );
  } else if (quantity.kind === "pool") {
    parts.push(
      `奖池还剩 ${amountText(quantity.left, activity.unit)}${quantity.share ? `（${quantity.share}）` : ""}`,
    );
  } else if (quantity.kind === "fuzzy") {
    parts.push(
      quantity.level === "empty"
        ? "已领完"
        : `余量${fuzzyLabels[quantity.level]}`,
    );
  } else {
    parts.push(
      `已领 ${formatCount(quantity.taken)} / ${formatCount(quantity.total)} 份`,
    );
  }
  if (!(activity.mode === "fixed" && quantity.kind === "fuzzy"))
    parts.push(`共 ${amountText(activity.totalAmount, activity.unit)}`);
  parts.push(`${clockLabel(view.openedAt)} 开放`);
  return parts.join(" · ");
}

/**
 * The line above the sender's own 名单: what the rows show only them, and
 * for a 🐟额红包 that every share went into 🐟额, said once here rather
 * than on every row (2026-12-02). 报名名单 has no payments: nothing to say
 * there but the 口令, nor of the 输入 of one kept from its sender until it is
 * over.
 */
function senderNote(
  { participation, fish, judge }: HongbaoActivity,
  kind: RosterKind,
) {
  const typed =
    participation === "password"
      ? "口令"
      : participation === "code" && !sealedNow({ judge })
        ? "输入"
        : "";
  if (kind === "registrations")
    return typed
      ? `这是你发的红包，每个人下面会多显示${typed}，只有你能看到。`
      : null;
  if (!fish)
    return `这是你发的红包，每个人下面会多显示${typed ? `${typed}和` : ""}付款状态，只有你能看到。`;
  return typed
    ? `这是你发的红包，每个人下面会多显示${typed}，只有你能看到。领到的都已存入各自的🐟额。`
    : "这是你发的红包，领到的都已存入各自的🐟额。";
}

/**
 * What a 模糊 红包 does not tell the others, for its sender: in the gold line
 * only, so a screenshot of the title and the numbers under it stays as the
 * others see it.
 */
function ownNote({ own }: HongbaoActivity, payouts: HongbaoData["payouts"]) {
  if (!own) return null;
  const { claimed, registered } = ownCounts(own, payouts);
  if (registered !== null)
    return `已报名 ${formatCount(registered)} 人，只有你能看到人数。`;
  return `已领 ${formatCount(claimed)} / ${formatCount(own.total)} 份，只有你能看到这个数。`;
}

/** What a 名单 opens with: one's own row in it is a short scroll away. */
const FIRST_BATCH = 20;

/**
 * The largest one share can be, known as the list opens: the column keeps
 * its width as more rows are read. Equal shares are all the same, until a
 * 加注 adds to them; any other is under the total.
 */
function largestShare(activity: HongbaoActivity) {
  const { totalAmount } = activity;
  const each = activity.mode === "fixed" ? activity.unitAmount : undefined;
  return (activity.raise?.count ? "" : each) || totalAmount || each || null;
}

/** How many people a list holds, as the public counts say (none if fuzzy). */
function totalOf(view: PublicView, kind: RosterKind) {
  if (view.quantity.kind !== "exact") return null;
  if (kind === "claims") return view.quantity.taken;
  if (kind === "winners") return view.draw?.winners ?? null;
  return view.draw?.registered ?? null;
}

const listName: Record<RosterKind, string> = {
  claims: "领取名单",
  winners: "中奖名单",
  registrations: "报名名单",
};

type RosterQuery = ReturnType<typeof useRosterList>["query"];

export function RosterPanel({
  data,
  lists,
  viewer,
  onClose,
  challengers,
  judged = false,
  proof,
  own,
  onPayment,
  children,
}: {
  data: Pick<
    HongbaoData,
    "activity" | "view" | "roster" | "author" | "payouts"
  >;
  /** The lists the rows came from: their state and their next pages. */
  lists: { claims: RosterQuery; registrations: RosterQuery };
  /** The viewer's username, for 挑战's own row. */
  viewer: string | null;
  onClose: () => void;
  /** 代码判定's 参与名单: 领到 (the claims) or 挑战 (everyone judged), 05 §7. */
  challengers?: ReturnType<typeof useChallengers>;
  /** Somebody was judged: with nobody paid yet, it opens on 挑战. */
  judged?: boolean;
  /** 开奖证明's line, under the numbers. */
  proof?: ReactNode;
  /** The viewer's own rows, for a list that has not read them yet. */
  own?: Partial<Record<RosterKind, RosterRow>>;
  /** The sender's rows: a payment, opened. */
  onPayment?: (paymentId: string) => void;
  /** After the list (开奖证明's dialog). */
  children?: ReactNode;
}) {
  const { activity, view, roster } = data;
  const [tab, setTab] = useState<"winners" | "registrations">("winners");
  const code = activity.participation === "code" && challengers !== undefined;
  // Chosen as it opens: a first share meanwhile does not turn the page.
  const [codeTab, setCodeTab] = useState<"claims" | "challengers">(() =>
    code &&
    judged &&
    (totalOf(view, "claims") ?? view.rosterPreview.length) === 0
      ? "challengers"
      : "claims",
  );
  const challenging = code && codeTab === "challengers";
  // The 口令 on the sender's rows: hidden while it runs, until asked here.
  const [passwordsRevealed, setPasswordsRevealed] = useState(false);
  const fuzzy = view.quantity.kind === "fuzzy";
  const kind: RosterKind =
    roster.kind === "claims"
      ? "claims"
      : roster.kind === "draw" && tab === "winners"
        ? "winners"
        : "registrations";
  const rows =
    roster.kind === "draw"
      ? kind === "winners"
        ? roster.winners
        : roster.registrations
      : roster.rows;
  const source =
    challenging && challengers
      ? challengers
      : kind === "registrations"
        ? lists.registrations
        : lists.claims;
  const pending =
    source.data !== undefined ? null : readFailed(source) ? "error" : "loading";
  // As the panel opens; another tab's list only slides over (11-motion §3).
  const arriving = useArrivingRows(pending === null);
  const list = useQueryLazyList({
    hasNextPage: source.hasNextPage,
    isFetchingNextPage: source.isFetchingNextPage,
    isFetchNextPageError: source.isFetchNextPageError,
    fetchNextPage: source.fetchNextPage,
    pageCount: source.data?.pages.length ?? 0,
  });
  const title = code ? "参与名单" : listName[kind];
  const kinds: RosterKind[] =
    roster.kind === "draw"
      ? ["winners", "registrations"]
      : [roster.kind === "claims" ? "claims" : "registrations"];
  const total = totalOf(view, kind);
  const challengerTotal = challengers?.data?.pages[0]?.total;
  const first = source.data?.pages[0];
  const tokens =
    (kind === "claims" || kind === "winners") && first && "tokens" in first
      ? first.tokens
      : undefined;
  const author = activity.author.displayName;
  // The sender also sees, per row, the 口令 used and the payment (the author
  // roster endpoints return both; only for the sender's own 红包).
  const detailOf = (row: RosterRow): RowDetail | null => {
    const payment = row.payment ?? null;
    // 自领: the sender's own, no payment (docs/self-claim-design.md).
    const self = row.titles.includes("self");
    if (!row.password && !payment && !self && !row.judge) return null;
    const why =
      payment && activity.points
        ? pointsSenderWords(payment, activity.points)
        : null;
    return {
      password: row.password ?? null,
      payment,
      self,
      ...(why ? { why } : {}),
      ...(row.judge ? { judge: row.judge } : {}),
    };
  };

  const note = data.author
    ? [
        ownNote(activity, data.payouts),
        challenging ? null : senderNote(activity, kind),
      ]
        .filter(Boolean)
        .join("")
    : "";
  // Theirs, over the list until they have scrolled to it. A list reads ahead
  // of the scroll, so one past the first batch is read long before.
  const [reached, setReached] = useState<RosterKind[]>([]);
  const onOwnReached = useCallback(
    () =>
      setReached((kinds) => (kinds.includes(kind) ? kinds : [...kinds, kind])),
    [kind],
  );
  const listed = rows.findIndex((row) => row.you);
  const ownRow =
    pending !== null || reached.includes(kind)
      ? null
      : listed < 0
        ? (own?.[kind] ?? null)
        : listed >= FIRST_BATCH
          ? (rows[listed] ?? null)
          : null;
  const passwordsShown = view.ended || code || passwordsRevealed;

  return (
    <>
      <header className="grid gap-1 px-5 pt-4 pb-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="roster-title" className="text-lg font-semibold text-ink">
            {title}
            {code || total === null ? "" : ` · ${formatCount(total)} 人`}
          </h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭"
            className="-mr-2 shrink-0"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
        <p className="flex min-w-0 items-center gap-1.5 text-sm text-ink-2">
          <Avatar name={author} src={activity.author.avatarUrl} size={18} />
          <span className="truncate">
            {author}的红包 · {activity.title}
          </span>
        </p>
        <p className="text-xs text-ink-3">
          {metaLine(activity, view)}
          {/* 个人令牌 (docs/personal-token-design.md §8): the keys below. */}
          {tokens ? ` · 其中 ${formatCount(tokens)} 人用令牌领` : ""}
        </p>
        {proof}
        {note && (
          <p className="flex items-center justify-between gap-2 text-xs text-gold-ink">
            <span>{note}</span>
            {/* 代码判定's inputs show as typed (05 §3); 口令 hide until asked. */}
            {activity.participation === "password" && !view.ended && (
              <RevealToggle
                what="名单里的口令"
                shown={passwordsRevealed}
                onToggle={() => setPasswordsRevealed((value) => !value)}
                className="-my-2 -mr-2 shrink-0 text-gold-ink"
              />
            )}
          </p>
        )}
      </header>
      {code && (
        <div className="mx-5 mb-3 grid">
          <Segmented
            label="名单"
            size="sm"
            stretch
            value={codeTab}
            onChange={setCodeTab}
            options={[
              {
                value: "claims",
                label: "领到",
                count: total ?? undefined,
              },
              {
                value: "challengers",
                label: "挑战",
                count: challengerTotal,
              },
            ]}
          />
        </div>
      )}
      {roster.kind === "draw" && (
        <div className="mx-5 mb-3 grid">
          <Segmented<RosterKind>
            label="名单"
            size="sm"
            stretch
            value={kind}
            onChange={(next) => {
              if (next === "winners" || next === "registrations") setTab(next);
            }}
            options={kinds.map((value) => ({
              value,
              label: listName[value],
              count: totalOf(view, value) ?? undefined,
            }))}
          />
        </div>
      )}
      <div
        className="flex min-h-0 flex-1 flex-col"
        style={amountColumn(largestShare(activity), activity.unit)}
      >
        {!challenging && <RosterHeader kind={kind} unit={activity.unit.unit} />}
        {!challenging && (
          <OwnRow
            key={kind}
            row={ownRow}
            kind={kind}
            unit={activity.unit}
            openedAt={view.openedAt}
            detail={data.author && ownRow ? detailOf(ownRow) : null}
            passwordsShown={passwordsShown}
            onPayment={onPayment}
          />
        )}
        {/* The list's own scroller: its end row is watched in it. */}
        <div className="view-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {/* Bars until the first batch is in (not 还没有人领取), and each
            tab's list fades in over the other's. */}
          <Swap
            id={pending ?? `rows:${challenging ? "challengers" : kind}`}
            place={challenging || kind === "registrations" ? 1 : 0}
          >
            {pending === "loading" ? (
              <RosterSkeleton />
            ) : pending === "error" ? (
              <RosterRetry onRetry={() => void source.refetch()} />
            ) : challenging ? (
              <ChallengerList
                items={(challengers?.data?.pages ?? []).flatMap(
                  (one) => one.items,
                )}
                list={list}
                viewer={viewer}
                arriving={arriving}
              />
            ) : (
              <RosterList
                rows={rows}
                list={list}
                kind={kind}
                unit={activity.unit}
                openedAt={view.openedAt}
                done={
                  total === null || fuzzy
                    ? "已全部加载"
                    : `共 ${formatCount(total)} 人`
                }
                detailOf={data.author ? detailOf : undefined}
                passwordsShown={passwordsShown}
                onOwnReached={ownRow ? onOwnReached : undefined}
                onPayment={onPayment}
                arriving={arriving}
              />
            )}
          </Swap>
        </div>
      </div>
      {children}
    </>
  );
}
