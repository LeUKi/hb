import {
  type AmountUnit,
  formatCount,
  type JudgeChallenger,
  LDC_UNIT,
  type PaymentView,
} from "@hb/contracts";
import { ChevronDown, KeyRound, RotateCw } from "lucide-react";
import { AnimatePresence } from "motion/react";
import {
  type CSSProperties,
  memo,
  type ReactElement,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/cn";
import type { RosterRow } from "../../lib/hongbao";
import { payoutLabel } from "../../lib/payment-display";
import { agoLabel, fullTime, sinceOpen } from "../../lib/roster-time";
import { textWidth } from "../../lib/text-width";
import { shownAmount } from "../../lib/units";
import { type LazyList, LazyListEnd } from "../page/lazy-list";
import { Bone } from "../page/page-state";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { PersonName } from "../ui/person";
import { ListItem, Reveal } from "../ui/reveal";
import { Squircle } from "../ui/squircle";
import { TagHint } from "../ui/tag-hint";
import { PasswordText, watchView } from "./password-text";
import { TitleBadges } from "./title-badge";

/** What the key on a 名单 row means (docs/personal-token-design.md §8). */
const TOKEN_HINT =
  "用个人令牌领的，也就是通过脚本或客户端领取，不是在网页上点的。";

const paymentText = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  gold: "text-gold-ink",
  neutral: "text-ink-3",
} as const;

/** Which list: claims (用时 + amount), sign-ups (用时), winners (amount). */
export type RosterKind = "claims" | "registrations" | "winners";

// Narrow windows trade column width for the name, so a long title badge
// ("我焯有桂！") still leaves room for a few characters of it. The window
// turning narrow or wide tweens one set into the other (布局补间). The
// amount's column is as wide as the 红包's longest one (amountWidth).
const columns: Record<RosterKind, string> = {
  claims:
    "grid-cols-[1.25rem_1.375rem_minmax(3em,1fr)_4.25rem_max(3rem,var(--roster-amount,0rem))] @wide/window:grid-cols-[1.75rem_1.375rem_minmax(3em,1fr)_5.25rem_max(3.5rem,var(--roster-amount,0rem))]",
  registrations:
    "grid-cols-[1.25rem_1.375rem_minmax(3em,1fr)_4.25rem] @wide/window:grid-cols-[1.75rem_1.375rem_minmax(3em,1fr)_5.25rem]",
  winners:
    "grid-cols-[1.25rem_1.375rem_minmax(3em,1fr)_max(3rem,var(--roster-amount,0rem))] @wide/window:grid-cols-[1.75rem_1.375rem_minmax(3em,1fr)_max(3.5rem,var(--roster-amount,0rem))]",
};

/** One digit of the amounts (mono at 14px), in rem. */
const DIGIT_REM = 0.53;
/** The longest amount not shortened to 万: "999,999.99". */
const FULL_AMOUNT = 99_999_999;

/**
 * Room for amounts up to this one, in rem. The header and the rows are grids
 * of their own, so it is worked out from the text: 1,000 and over used to
 * run out of the column, and on a phone out of the window. One shown short
 * ("1.2亿") may have shares written in full, which are longer.
 */
export function amountWidth(largest: string | number | null, unit: AmountUnit) {
  if (largest === null) return "0rem";
  const shown = shownAmount(largest, unit);
  const width = shown.short
    ? textWidth(shownAmount(FULL_AMOUNT - (FULL_AMOUNT % unit.step), unit).text)
    : textWidth(shown.text);
  return `${(width * DIGIT_REM).toFixed(2)}rem`;
}

/** The amounts' column for a list and its header, set once around both. */
export function amountColumn(
  largest: string | null,
  unit: AmountUnit,
): CSSProperties {
  return { "--roster-amount": amountWidth(largest, unit) } as CSSProperties;
}

const who: Record<RosterKind, string> = {
  claims: "领取者",
  registrations: "报名人",
  winners: "中奖人",
};

/** The column labels, kept apart from the rows so the list can scroll. */
export function RosterHeader({
  kind,
  unit = "LDC",
}: {
  kind: RosterKind;
  /** The 红包's unit: LDC, or its 三方积分's. */
  unit?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={`grid h-8 items-center gap-x-2 border-b border-line px-6 text-xs text-ink-3 transition-[grid-template-columns,column-gap] duration-[420ms] ease-[cubic-bezier(0.2,0,0,1)] @wide/window:gap-x-2.5 ${columns[kind]}`}
    >
      <span className="text-right">#</span>
      <span />
      <span>{who[kind]}</span>
      {kind !== "winners" && <span className="text-right">用时</span>}
      {kind !== "registrations" && <span className="text-right">{unit}</span>}
    </div>
  );
}

/**
 * What only the sender sees on a row: the 口令 used and the payment. A
 * 🐟额红包's shares all went into 🐟额, said once above the list rather
 * than on every row (2026-12-02).
 */
export type RowDetail = {
  password: string | null;
  payment: PaymentView | null;
  /** 自领: the sender's own share, never paid (docs/self-claim-design.md). */
  self?: boolean;
  /** 代码判定: what was typed, and the code's own number when pulled in. */
  judge?: RosterRow["judge"];
  /** A 三方积分 payout that is not out: why, said on a tap of its state. */
  why?: string | null;
};

/** 代码判定: "判定器给 30.00，按上限发 20.00" (07 §6). */
const pulledIn = {
  cap: "按上限发",
  floor: "按每份至少发",
  last: "最后一份发",
} as const;

/**
 * What the narrowest line of a row holds of it, in half-width characters:
 * only a longer one is measured.
 */
const TYPED_FITS = 8;

let ruler: CanvasRenderingContext2D | null | undefined;

/**
 * Whether the text is cut on its line, by the room after the label and not
 * by what is drawn there: that scrambles as the eye shows it, and ⌄ itself
 * takes some. null: nothing to measure.
 */
function useCut(line: RefObject<HTMLElement | null>, text: string | null) {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const box = line.current;
    const [label, typed] = box?.children ?? [];
    if (text === null || !box || !label || !typed) return;
    ruler ??= document.createElement("canvas").getContext("2d");
    if (!ruler) return;
    const style = getComputedStyle(typed);
    ruler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const needs = ruler.measureText(text).width;
    const gap = Number.parseFloat(getComputedStyle(box).columnGap) || 0;
    const measure = () =>
      setCut(
        needs >
          box.getBoundingClientRect().width -
            label.getBoundingClientRect().width -
            gap +
            0.5,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [line, text]);
  return cut;
}

/**
 * What was typed (口令 or 代码判定's 输入), on one line cut short: a long
 * one (a game's ticket ran to six lines, 2026-12-02) opens to the whole of
 * it on a tap, and closes on another, a small gold ⌄ after it saying so (it
 * turns up when open), as 展开全部 N 行 has. Long is what a phone's line
 * cannot hold, 汉字 counted as two; no row measures itself (a long 名单
 * scrolls), so on a wide window one just fitting still has its ⌄. Short
 * ones are plain text. A hidden 口令 never has the ⌄, which would tell its
 * length (the stand-in is always 8 letters), and hiding closes an open one.
 */
function Typed({
  label,
  text,
  shown,
  seed,
}: {
  label: string;
  text: string;
  shown: boolean;
  seed: string;
}) {
  const [open, setOpen] = useState(false);
  if (open && !shown) setOpen(false);
  const line = useRef<HTMLSpanElement>(null);
  const long = shown && textWidth(text) > TYPED_FITS;
  const cut = useCut(line, long ? text : null);
  const what = open ? `收起${label}` : `展开完整的${label}`;
  return (
    <span
      ref={line}
      className="relative flex min-w-[8em] flex-1 items-baseline gap-1"
    >
      <span className="shrink-0">{label}</span>
      <PasswordText
        text={text}
        shown={shown}
        seed={seed}
        wrap={open}
        className="min-w-0"
      />
      {long && (cut || open) && (
        <>
          <ChevronDown
            aria-hidden="true"
            className={`mb-px size-3.5 shrink-0 self-end text-gold-ink transition-transform ${
              open ? "rotate-180" : ""
            }`}
          />
          {/* Over the line, not around it: the text scrambles as the eye
              shows it, and moving it into a button would start it anew. */}
          <button
            type="button"
            aria-expanded={open}
            aria-label={what}
            title={what}
            onClick={() => setOpen((value) => !value)}
            className="absolute inset-0 cursor-pointer"
          />
        </>
      )}
    </span>
  );
}

/** The gold “你” after the viewer's own name, here and on 🎲. */
export function YouMark() {
  return (
    <Squircle radius={7}>
      <span className="chip chip-gold h-5 shrink-0 px-1.5 text-xs">你</span>
    </Squircle>
  );
}

/**
 * A row's line, a squircle only when it is the viewer's own: no other row
 * paints anything for the shape to cut (sweep 2026-11-21 P9), and each one
 * cost a style read, a measure, a resize watch and a second render, on every
 * row of a long 名单.
 */
function RowShape({ you, children }: { you: boolean; children: ReactElement }) {
  return you ? <Squircle radius={10}>{children}</Squircle> : children;
}

type RowProps = {
  row: RosterRow;
  kind: RosterKind;
  unit: AmountUnit;
  openedAt: number;
  detail?: RowDetail | null;
  passwordsShown: boolean;
  onPayment?: (id: string) => void;
};

/** One person, one line: rank, avatar, name, titles, 用时, amount. */
function RowLine({
  row,
  kind,
  unit,
  openedAt,
  detail,
  passwordsShown,
  onPayment,
}: RowProps) {
  // 三方积分: why this one is not out, open under the line.
  const [asked, setAsked] = useState(false);
  // 代码判定: from the second time on; the first is what every claim is.
  const again =
    row.attempt !== undefined && row.attempt !== null && row.attempt > 1;
  const state = detail?.payment ? payoutLabel(detail.payment) : null;
  return (
    <RowShape you={row.you}>
      <div
        title={fullTime(row.at)}
        className={`grid items-center gap-x-2 px-4 transition-[grid-template-columns,column-gap] duration-[420ms] ease-[cubic-bezier(0.2,0,0,1)] @wide/window:gap-x-2.5 ${columns[kind]} ${
          detail || again ? "py-1.5" : "min-h-10 py-1"
        } ${row.you ? "bg-gold-soft" : ""}`}
      >
        {/* The column heads are hidden from screen readers (the list
              scrolls apart from them): each cell names itself. */}
        <span
          className={cn(
            "font-mono text-xs tabular-nums",
            kind !== "registrations" && row.rank <= 3
              ? "rank-medal justify-self-end"
              : "text-right text-ink-3",
          )}
          data-rank={row.rank}
        >
          <span className="sr-only">第</span>
          {row.rank}
          <span className="sr-only">位</span>
        </span>
        <Avatar name={row.name} src={row.avatarUrl} size={22} />
        <span className="flex min-w-0 flex-col gap-0.5">
          {/* A long name is cut to make room for the marks, down to 2.5em;
              what does not fit then goes on a line of its own, not over
              the 用时. */}
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <PersonName
              name={row.name}
              username={row.username}
              avatarUrl={row.avatarUrl}
              className="max-w-max min-w-0 grow basis-[2.5em] text-sm text-ink"
            />
            {/* Taken with a 个人令牌 (docs/personal-token-design.md
                  §8): a quiet key, its meaning on a tap. */}
            {row.token && (
              <TagHint
                hint={TOKEN_HINT}
                aria-label="用令牌领的"
                className="inline-flex shrink-0 items-center text-ink-3"
              >
                <KeyRound aria-hidden="true" className="size-3.5" />
              </TagHint>
            )}
            {row.you && <YouMark />}
            <TitleBadges titles={row.titles} className="flex-wrap" />
          </span>
          {(detail || again) && (
            // One line: what was typed, cut short, then the state at its
            // end; the rest wraps only when the window is too narrow.
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-ink-3">
              {/* 代码判定: on which of their judged submissions (05 §7). */}
              {again && (
                <span className="shrink-0">第 {row.attempt} 次领到</span>
              )}
              {detail?.password && (
                <Typed
                  label="口令"
                  text={detail.password}
                  shown={passwordsShown}
                  seed={row.id}
                />
              )}
              {/* None from a 封票 one that is not over (judge-wake §5). */}
              {detail?.judge?.input !== undefined && (
                <Typed
                  label="输入"
                  text={detail.judge.input}
                  shown={passwordsShown}
                  seed={row.id}
                />
              )}
              {detail?.judge?.asked && detail.judge.note && (
                <span className="shrink-0">
                  判定器给 {shownAmount(detail.judge.asked, unit).text}，
                  {pulledIn[detail.judge.note]}{" "}
                  {row.amount ? shownAmount(row.amount, unit).text : ""}
                </span>
              )}
              {detail?.self && (
                <span className="inline-flex shrink-0 items-center gap-1 text-ink-3">
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-current"
                  />
                  自领
                </span>
              )}
              {/* A 三方积分 payout (pp_…) has no 付款详情 page here:
                    its state, and why it is not out (third-party-points
                    §15 no. 8). */}
              {state && detail?.why ? (
                <button
                  type="button"
                  aria-expanded={asked}
                  onClick={() => setAsked((value) => !value)}
                  className={`inline-flex shrink-0 items-center gap-1 underline-offset-2 hover:underline ${paymentText[state.tone]}`}
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-current"
                  />
                  {state.text}
                  <ChevronDown
                    aria-hidden="true"
                    className={`-ml-0.5 size-3.5 transition-transform ${
                      asked ? "rotate-180" : ""
                    }`}
                  />
                </button>
              ) : state && detail?.payment?.id.startsWith("pp_") ? (
                <span
                  className={`inline-flex shrink-0 items-center gap-1 ${paymentText[state.tone]}`}
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-current"
                  />
                  {state.text}
                </span>
              ) : (
                state && (
                  <button
                    type="button"
                    onClick={() => onPayment?.(detail?.payment?.id ?? "")}
                    className={`inline-flex shrink-0 items-center gap-1 underline-offset-2 hover:underline ${paymentText[state.tone]}`}
                  >
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-current"
                    />
                    {state.text}
                  </button>
                )
              )}
            </span>
          )}
        </span>
        {kind !== "winners" && (
          <span className="text-right font-mono text-xs text-ink-2 tabular-nums transition-[font-size] duration-[420ms] ease-[cubic-bezier(0.2,0,0,1)] @wide/window:text-sm">
            <span className="sr-only">用时</span>
            {sinceOpen(row.at - openedAt)}
          </span>
        )}
        {kind !== "registrations" && (
          <span className="text-right font-mono text-sm font-medium text-ink tabular-nums">
            {row.amount ? shownAmount(row.amount, unit).text : row.amount}
            <span className="sr-only"> {unit.unit}</span>
          </span>
        )}
        {/* Under the whole line, not in the name's narrow column: there it
            ran to five lines on a phone. */}
        {detail?.why && (
          <div className="col-start-3 -col-end-1">
            <Reveal show={asked}>
              <p className="pt-0.5 text-xs text-ink-2 [overflow-wrap:anywhere]">
                {detail.why}
              </p>
            </Reveal>
          </div>
        )}
      </div>
    </RowShape>
  );
}

/**
 * One of the 名单. A long one renders again with every read of its 红包: only
 * a row that changed does.
 */
const Row = memo(function Row({
  onReached,
  ...props
}: RowProps & { onReached?: (() => void) | undefined }) {
  return (
    <ListItem>
      <RowLine {...props} />
      {onReached && <Reached onReached={onReached} />}
    </ListItem>
  );
});

/** Says once the end of its row has been scrolled to. */
function Reached({ onReached }: { onReached: () => void }) {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = mark.current;
    if (!element) return;
    return watchView(element, (inView) => {
      if (inView) onReached();
    });
  }, [onReached]);
  return <span ref={mark} aria-hidden="true" className="-mt-px block h-px" />;
}

/**
 * The viewer's own row, under the column heads while it is pages down: which
 * place they have, without scrolling to it. It closes once they have
 * scrolled that far.
 */
export function OwnRow({
  row,
  ...props
}: Omit<RowProps, "row"> & { row: RosterRow | null }) {
  return (
    // As it opens it is clipped, and the long list under it would squeeze it
    // to a strip.
    <div className="shrink-0">
      <Reveal show={row !== null}>
        {row && (
          <section aria-label="你在名单里的位置" className="px-2 pt-1">
            <RowLine row={row} {...props} />
          </section>
        )}
      </Reveal>
    </div>
  );
}

/** The rows read so far: nearing the end of the list reads the next 20. */
export function RosterList({
  rows,
  list,
  kind,
  unit = LDC_UNIT,
  openedAt,
  done,
  detailOf,
  passwordsShown = true,
  onPayment,
  arriving,
  onOwnReached,
}: {
  rows: RosterRow[];
  list: LazyList;
  kind: RosterKind;
  /** The 红包's unit: LDC, or its 三方积分's. */
  unit?: AmountUnit;
  openedAt: number;
  /** What the end says once everything is in. */
  done: string;
  /** The sender's extra line per row (only for the 红包's sender). */
  detailOf?: (row: RosterRow) => RowDetail | null;
  /** The 口令 on those lines: hidden while the 红包 runs, until asked. */
  passwordsShown?: boolean;
  onPayment?: (id: string) => void;
  /** While the panel opens (useArrivingRows): its rows come up in turn. */
  arriving?: string;
  /** Asked for while the viewer's own row stands over the list (OwnRow). */
  onOwnReached?: (() => void) | undefined;
}) {
  if (rows.length === 0 && list.state === "done")
    return (
      <p className="px-6 py-8 text-center text-sm text-ink-3">
        {kind === "claims"
          ? "还没有人领取。"
          : kind === "winners"
            ? "没有人中奖。"
            : "还没有人报名。"}
      </p>
    );
  return (
    <>
      <ol
        className={cn("grid px-2 py-1", arriving)}
        aria-busy={list.state === "loading" || undefined}
      >
        <AnimatePresence initial={false}>
          {rows.map((row) => (
            <Row
              key={row.id}
              row={row}
              kind={kind}
              unit={unit}
              openedAt={openedAt}
              detail={detailOf?.(row)}
              passwordsShown={passwordsShown}
              onPayment={onPayment}
              onReached={row.you ? onOwnReached : undefined}
            />
          ))}
        </AnimatePresence>
      </ol>
      <LazyListEnd
        list={list}
        done={done}
        className="min-h-0 px-6 pt-1 pb-4 text-xs"
      />
    </>
  );
}

/**
 * 参与名单 · 挑战 (05 §7): one line each, the latest judged first — the
 * person, 判定 N 次 under the name, 领到了 if they did, and how long ago.
 * The times move on by themselves.
 */
export function ChallengerList({
  items,
  list,
  viewer,
  arriving,
}: {
  items: JudgeChallenger[];
  list: LazyList;
  /** The viewer's username: their own row is marked "你". */
  viewer: string | null;
  /** As RosterList's. */
  arriving?: string;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (items.length === 0 && list.state === "done")
    return (
      <p className="px-6 py-8 text-center text-sm text-ink-3">还没有人挑战。</p>
    );
  return (
    <>
      <ol
        className={cn("grid px-2 py-1", arriving)}
        aria-busy={list.state === "loading" || undefined}
      >
        <AnimatePresence initial={false}>
          {items.map((item) => {
            const at = Date.parse(item.lastAt);
            const name = item.displayName || item.username;
            const you = viewer !== null && item.username === viewer;
            return (
              <ListItem key={item.username}>
                <RowShape you={you}>
                  <div
                    title={fullTime(at)}
                    className={`grid grid-cols-[1.375rem_minmax(3em,1fr)_auto] items-center gap-x-2.5 px-4 py-1.5 ${
                      you ? "bg-gold-soft" : ""
                    }`}
                  >
                    <Avatar name={name} src={item.avatarUrl} size={22} />
                    <span className="grid min-w-0 gap-0.5">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <PersonName
                          name={name}
                          username={item.username}
                          avatarUrl={item.avatarUrl}
                          className="min-w-[2.5em] text-sm text-ink"
                        />
                        {you && <YouMark />}
                        {item.claimed && (
                          <span className="shrink-0 text-xs text-success">
                            领到了
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-ink-3 tabular-nums">
                        判定 {formatCount(item.judged)} 次
                      </span>
                    </span>
                    <span className="text-right text-xs text-ink-3 tabular-nums">
                      <span className="sr-only">最近一次 </span>
                      {agoLabel(at, now)}
                    </span>
                  </div>
                </RowShape>
              </ListItem>
            );
          })}
        </AnimatePresence>
      </ol>
      <LazyListEnd
        list={list}
        done="已全部加载"
        className="min-h-0 px-6 pt-1 pb-4 text-xs"
      />
    </>
  );
}

/** Grey rows where the roster goes, before its first batch is in. */
export function RosterSkeleton() {
  return (
    <div className="grid px-2 py-1">
      <p role="status" className="sr-only">
        正在读取…
      </p>
      <div aria-hidden="true" className="grid">
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="flex h-10 items-center gap-2.5 px-4">
            <Bone className="h-3 w-4" />
            <Bone className="size-6 shrink-0" radius={12} />
            <Bone className={row % 2 ? "h-3 w-20" : "h-3 w-28"} />
            <span className="flex-1" />
            <Bone className="h-3 w-12" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The roster's first batch could not be read: say so, with 重试. */
export function RosterRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="grid justify-items-center gap-2 px-6 py-8 text-center text-sm text-ink-3">
      <p role="alert">名单读取失败。</p>
      <Button size="sm" variant="quiet" onClick={onRetry}>
        <RotateCw aria-hidden="true" />
        重试
      </Button>
    </div>
  );
}
