import {
  BALANCE_LIMITS,
  type BalanceTopup,
  formatCount,
  type OwnerAdjustmentInput,
} from "@hb/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useId, useRef, useState } from "react";
import { ActivityRequestError, failureText } from "../../lib/activities";
import {
  type BalanceFilter,
  type BalancePage,
  useBalancePages,
  useCheckOpenTopups,
  useInviteActions,
  useInviteePreview,
  useMyInvites,
  useOwnerAdjustment,
  writeFailureText,
} from "../../lib/balance";
import { cn } from "../../lib/cn";
import { onLinkClick } from "../../lib/link-click";
import { scrollBehavior } from "../../lib/motion";
import { clockLabel, clockSeconds } from "../../lib/roster-time";
import { type SessionUser, useSessionUser } from "../../lib/session";
import { typedAmount } from "../../lib/units";
import { ApiKeysEntry } from "../balance/api-keys";
import { PlusBadge, PlusName, PlusTag } from "../balance/plus";
import { BalanceRow, balanceRecordId } from "../balance/records";
import { typedMinor } from "../balance/states";
import { TopupDialog } from "../balance/topup-dialog";
import {
  TransferDetailDialog,
  TransferDialog,
  type TransferPrefill,
  useKeptOnceRequest,
} from "../balance/transfer";
import { WithdrawDialog } from "../balance/withdraw-dialog";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import {
  Callout,
  EmptyNote,
  Facts,
  Page,
  PageHeader,
  Panel,
} from "../page/page";
import { PageLoad, queryLoad, ResultLoad, resultOf } from "../page/page-state";
import { ConfirmDialog } from "../shell/confirm-dialog";
import { useSearchChoice, useSearchStep } from "../shell/use-search-choice";
import { Button } from "../ui/button";
import { MoreLink } from "../ui/button-link";
import { CopyButton } from "../ui/copy-button";
import { Field, isPlainEnter, Segmented, TextInput } from "../ui/field";
import { useArrivingRows } from "../ui/first-show";
import { Fish, fishText } from "../ui/fish";
import { PersonLine } from "../ui/person-line";
import { Reveal, Swap } from "../ui/reveal";
import { StatusChip } from "../ui/status-chip";
import { useSettled } from "./admin/admin-frame";
import { MessageView } from "./message-view";

// 网站管理's 🐟额 lists use the same words.
export { hongbaoWords } from "../balance/records";
export { topupStatusText, topupStatusTone } from "../balance/states";

/** The page's figures: kept while another filter's list loads. */
type Summary = Pick<
  BalancePage,
  "settings" | "account" | "openTopups" | "access" | "plus"
>;

/** As the switcher has them, left to right. */
const recordFilters: BalanceFilter[] = [
  "all",
  "topup",
  "withdrawal",
  "transfer",
  "adjustment",
  "hongbao",
];

const emptyTitle: Record<BalanceFilter, string> = {
  all: "还没有明细",
  topup: "没有转入记录",
  withdrawal: "没有转出记录",
  transfer: "没有转账记录",
  adjustment: "没有补加或扣回的记录",
  hongbao: "没有🐟额红包的记录",
};

/**
 * A figure's note that leads to what it is made of: small as the note is,
 * and taller to press than it looks.
 */
function NoteLink({
  href,
  onGo,
  children,
}: {
  /** To another page: a real link. Without it, a place on this one. */
  href?: string;
  onGo: () => void;
  children: string;
}) {
  const className =
    "-my-1.5 inline-block py-1.5 text-left transition-colors hover:text-ink";
  const body = (
    <>
      {children.slice(0, -4)}
      {/* In a narrow column the arrow goes down with the last words. */}
      <span className="whitespace-nowrap">
        {children.slice(-4)}
        <ChevronRight
          className="ml-0.5 inline size-3.5 align-[-0.2em]"
          aria-hidden="true"
        />
      </span>
    </>
  );
  return href ? (
    <a
      href={href}
      onClick={(event) => onLinkClick(event, onGo)}
      className={className}
    >
      {body}
    </a>
  ) : (
    <button type="button" onClick={onGo} className={className}>
      {body}
    </button>
  );
}

/**
 * 🐟额: what is kept here, what came in and why it changed. Only for
 * accounts the allowlist lets in, until it is open to everyone.
 */
export function BalanceView() {
  const user = useSessionUser();
  if (!user) return null;
  return <Balance key={user.id} user={user} />;
}

function Balance({ user }: { user: SessionUser }) {
  const [filter, setFilter] = useSearchChoice<BalanceFilter>(
    "filter",
    "all",
    recordFilters,
  );
  const query = useBalancePages(user.id, filter);
  // The first rows come up in turn; another filter's slide in (11-motion §2, §3).
  const arriving = useArrivingRows(query.data !== undefined);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  const closed =
    query.error instanceof ActivityRequestError &&
    query.error.code === "BALANCE_NOT_OPEN";
  useCheckOpenTopups(user.id, !closed && query.data !== undefined);
  const first = query.data?.pages[0];
  const kept = useRef<Summary | undefined>(undefined);
  if (first) kept.current = first;
  const summary = first ?? kept.current;
  const records = query.data?.pages.flatMap((page) => page.items) ?? [];
  // The one 还没到账 still to be paid, from the rows read: kept while a
  // filter without 转入 shows. Not one Credit 站's answer did not match.
  const lastPending = useRef<BalanceTopup | undefined>(undefined);
  if (first && !query.isPlaceholderData) {
    const pending = records.find(
      (record) =>
        record.type === "topup" &&
        record.topup.status === "pending" &&
        record.topup.flag !== "mismatch" &&
        record.topup.payableUntil > Date.now(),
    );
    if (pending?.type === "topup") lastPending.current = pending.topup;
    else if (filter === "all" || filter === "topup")
      lastPending.current = undefined;
  }
  const pendingTopup =
    summary?.openTopups === 1 ? lastPending.current : undefined;
  const navigate = useNavigate();
  const recordsTop = useRef<HTMLDivElement>(null);
  /** Goes to 明细 under one filter: which ones a figure is made of. */
  const showRecords = (next: BalanceFilter) => {
    setFilter(next);
    recordsTop.current?.scrollIntoView({
      block: "start",
      behavior: scrollBehavior(),
    });
  };
  const [topupOpen, setTopupOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  // 转账, blank or for someone in particular: a new form for each of these.
  const [transferOpen, setTransferOpen] = useState(false);
  const [prefill, setPrefill] = useState<{
    seq: number;
    form?: TransferPrefill;
  }>({ seq: 0 });
  // One 转账 opened, in the address: Back closes it, and a link can go
  // straight to it (07 §14).
  const openedTransfer = useSearchStep("transfer");
  // The 站长's own 补加 / 扣回 (balance-design §15); the way stays as the
  // dialog fades out.
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [ownerWay, setOwnerWay] = useState<"add" | "deduct">("add");

  // Neither invited nor anything here yet (docs/balance-design.md §13). Not
  // under an open 转入🐟额: 转入对所有人开放 turned off meanwhile, and what
  // the press was answered is read there first (docs/topup-open-design.md §2).
  if (closed && !(topupOpen && summary))
    return (
      <MessageView
        title="🐟额"
        text="还没有🐟额。受邀开通🐟额 PLUS，或者领到🐟额红包、收到转账、领到的奖励转入🐟额后就有了。"
      />
    );
  return (
    <PageLoad
      load={queryLoad(query)}
      frame={{ ...queryLoad(query), hasData: summary !== undefined }}
    >
      {summary && (
        <Page>
          <PageHeader
            refreshable
            title={
              <span className="inline-flex items-center gap-2">
                🐟额
                {/* 🐟额 PLUS: what it adds, and inviting (§13). */}
                <PlusTag
                  plus={summary.plus}
                  onInvite={() => setInviteOpen(true)}
                />
              </span>
            }
            actions={
              <>
                {/* The 站长 cannot pay their own app or be paid by it:
                    补加 and 扣回 their own 🐟 instead. */}
                {summary.access.owner ? (
                  <>
                    <Button
                      variant="primary"
                      onClick={() => {
                        setOwnerWay("add");
                        setOwnerOpen(true);
                      }}
                    >
                      补加
                    </Button>
                    <Button
                      onClick={() => {
                        setOwnerWay("deduct");
                        setOwnerOpen(true);
                      }}
                    >
                      扣回
                    </Button>
                  </>
                ) : (
                  <>
                    {summary.access.topup && (
                      <Button
                        variant="primary"
                        aria-disabled={
                          !summary.settings.topupEnabled || undefined
                        }
                        data-disabled={
                          !summary.settings.topupEnabled || undefined
                        }
                        onClick={() => {
                          if (summary.settings.topupEnabled) setTopupOpen(true);
                        }}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          {summary.settings.topupEnabled ? "转入" : "转入暂停"}
                          {/* Everyone's while 转入对所有人开放 is on
                              (docs/topup-open-design.md §3.2). */}
                          {!summary.plus.topupOpen && (
                            <PlusBadge onAccent wideOnly />
                          )}
                        </span>
                      </Button>
                    )}
                    <Button
                      aria-disabled={
                        !summary.settings.withdrawEnabled || undefined
                      }
                      data-disabled={
                        !summary.settings.withdrawEnabled || undefined
                      }
                      onClick={() => {
                        if (summary.settings.withdrawEnabled)
                          setWithdrawOpen(true);
                      }}
                    >
                      {summary.settings.withdrawEnabled ? "转出" : "转出暂停"}
                    </Button>
                  </>
                )}
                {summary.access.transfer && (
                  <Button
                    aria-disabled={
                      !summary.settings.transferEnabled || undefined
                    }
                    data-disabled={
                      !summary.settings.transferEnabled || undefined
                    }
                    onClick={() => {
                      if (summary.settings.transferEnabled)
                        setTransferOpen(true);
                    }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {summary.settings.transferEnabled ? "转账" : "转账暂停"}
                      <PlusBadge wideOnly />
                    </span>
                  </Button>
                )}
              </>
            }
          />
          <Panel className="grid gap-3 p-5">
            <Facts
              className={
                summary.account.withdrawingMinor > 0 &&
                summary.account.unclaimedMinor > 0
                  ? // On a phone the third takes the line, for its notes.
                    "@wide/window:grid-cols-3 [&>:last-child]:col-span-2 @wide/window:[&>:last-child]:col-span-1"
                  : "@wide/window:grid-cols-2"
              }
              items={[
                {
                  label: "可用",
                  value: <Fish minor={summary.account.availableMinor} />,
                },
                ...(summary.account.withdrawingMinor > 0
                  ? [
                      {
                        label: "转出中",
                        value: (
                          <Fish minor={summary.account.withdrawingMinor} />
                        ),
                        note: (
                          <NoteLink onGo={() => showRecords("withdrawal")}>
                            看是哪几笔
                          </NoteLink>
                        ),
                      },
                    ]
                  : []),
                // Not 待领取: on one's own page that reads as something to take.
                ...(summary.account.unclaimedMinor > 0
                  ? [
                      {
                        label: "发出未领",
                        value: <Fish minor={summary.account.unclaimedMinor} />,
                        // 你发的🐟额红包里还没被领走的部分, 定时开放 ones
                        // among them: they are drafts in 红包记录, so the
                        // link goes to all of it.
                        note: (
                          <>
                            <NoteLink
                              href="/history"
                              onGo={() => void navigate({ to: "/history" })}
                            >
                              红包结束后退回可用
                            </NoteLink>
                            {summary.account.scheduledMinor > 0 && (
                              <span className="block">
                                含定时开放的{" "}
                                <span className="whitespace-nowrap">
                                  {fishText(summary.account.scheduledMinor)} 🐟
                                </span>
                              </span>
                            )}
                          </>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
            {/* Below nothing: why, and what comes next (balance-design §4). */}
            {summary.account.availableMinor < 0 && (
              <p className="text-xs text-ink-3">
                <NoteLink onGo={() => showRecords("adjustment")}>
                  站长扣回时不够扣，之后收到的🐟会先补上
                </NoteLink>
              </p>
            )}
            <p className="text-xs text-ink-3">
              {summary.settings.hongbaoEnabled &&
              summary.account.availableMinor >= 0
                ? "1 🐟 = 1 LDC，由本站托管，可用于发红包。"
                : "1 🐟 = 1 LDC，由本站托管。"}
            </p>
          </Panel>
          <Reveal show={summary.openTopups > 0}>
            <Callout
              tone="warning"
              action={
                <MoreLink
                  className="-mx-2.5 -my-1.5 text-inherit"
                  href={
                    pendingTopup
                      ? `/balance/${pendingTopup.id}`
                      : "/balance?filter=topup"
                  }
                  onGo={() => {
                    if (pendingTopup)
                      void navigate({
                        to: "/balance/$topupId",
                        params: { topupId: pendingTopup.id },
                      });
                    else showRecords("topup");
                  }}
                >
                  {pendingTopup ? "看这一笔" : "去看"}
                </MoreLink>
              }
            >
              {pendingTopup ? (
                <>
                  有 1 笔转入还没到账：
                  <span className="inline-block">
                    {fishText(pendingTopup.creditMinor)} 🐟，
                  </span>
                  <span className="inline-block">
                    {clockLabel(pendingTopup.createdAt)} 下单。
                  </span>
                </>
              ) : (
                `有 ${formatCount(summary.openTopups)} 笔转入还没到账。`
              )}
            </Callout>
          </Reveal>
          {/* Above 明细: the list loads on as it is scrolled, never ending. */}
          {summary.access.keys && <ApiKeysEntry user={user} />}
          <div ref={recordsTop} className="min-w-0 scroll-mt-4">
            <Segmented
              label="明细筛选"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "全部" },
                { value: "topup", label: "转入" },
                { value: "withdrawal", label: "转出" },
                { value: "transfer", label: "转账" },
                { value: "adjustment", label: "调整" },
                { value: "hongbao", label: "红包" },
              ]}
            />
          </div>
          <ResultLoad
            id={`${filter}:${records.length > 0 ? "rows" : "empty"}`}
            place={recordFilters.indexOf(filter)}
            load={resultOf(query)}
          >
            {records.length === 0 ? (
              <EmptyNote
                title={emptyTitle[filter]}
                text={
                  filter === "all"
                    ? "转入、转出、转账和🐟额红包，每一笔都在这里。"
                    : "换个筛选看看。"
                }
              />
            ) : (
              <div className="grid gap-2">
                <Panel
                  as="ul"
                  className={cn("flex flex-col gap-0.5 p-1.5", arriving)}
                >
                  <AnimatePresence initial={false}>
                    {records.map((record) => (
                      <BalanceRow
                        key={balanceRecordId(record)}
                        record={record}
                        onOpenTransfer={openedTransfer.open}
                      />
                    ))}
                  </AnimatePresence>
                </Panel>
                <LazyListEnd
                  list={list}
                  done={`共 ${formatCount(records.length)} 条`}
                />
              </div>
            )}
          </ResultLoad>
          <TopupDialog
            open={topupOpen}
            onClose={() => setTopupOpen(false)}
            user={user}
            settings={summary.settings}
            plusOnly={!summary.plus.topupOpen}
          />
          <OwnerAdjustDialog
            open={ownerOpen}
            onClose={() => setOwnerOpen(false)}
            user={user}
            direction={ownerWay}
            availableMinor={summary.account.availableMinor}
          />
          <WithdrawDialog
            open={withdrawOpen}
            onClose={() => setWithdrawOpen(false)}
            user={user}
            settings={summary.settings}
            availableMinor={summary.account.availableMinor}
          />
          <InviteDialog
            open={inviteOpen}
            onClose={() => setInviteOpen(false)}
            user={user}
          />
          <TransferDialog
            key={prefill.seq}
            prefill={prefill.form}
            open={transferOpen}
            onClose={() => setTransferOpen(false)}
            user={user}
            settings={summary.settings}
            availableMinor={summary.account.availableMinor}
          />
          <TransferDetailDialog
            user={user}
            id={openedTransfer.value}
            onClose={openedTransfer.close}
            onOpen={openedTransfer.move}
            returnFrom={{
              availableMinor: summary.account.availableMinor,
              enabled: summary.settings.transferEnabled,
            }}
            back="none"
            onTransfer={
              summary.access.transfer && summary.settings.transferEnabled
                ? (form) => {
                    setPrefill((last) => ({ seq: last.seq + 1, form }));
                    setTransferOpen(true);
                  }
                : undefined
            }
          />
        </Page>
      )}
    </PageLoad>
  );
}

/**
 * The 站长's own 补加 or 扣回 (docs/balance-design.md §15): the button
 * pressed is the choice, so only the amount. No payment either way: the
 * 站长's 🐟 rests on the platform app's LDC, which is theirs.
 */
function OwnerAdjustDialog({
  open,
  onClose,
  user,
  direction,
  availableMinor,
}: {
  open: boolean;
  onClose: () => void;
  user: SessionUser;
  direction: "add" | "deduct";
  availableMinor: number;
}) {
  const inputId = useId();
  // Each way keeps its own: a 补加 whose outcome is unknown comes back
  // when 补加 is pressed again, and goes as the same request (sweep
  // 2026-11-21 E1).
  const once = useKeptOnceRequest<OwnerAdjustmentInput>(
    `owner-${direction}`,
    user.id,
  );
  const [typed, setTyped] = useState(() => once.kept()?.amount ?? "");
  const [error, setError] = useState<string | null>(null);
  // The way changes (a press while it is closed): that way's box.
  const [way, setWay] = useState(direction);
  if (way !== direction) {
    setWay(direction);
    setTyped(once.kept()?.amount ?? "");
  }
  const adjust = useOwnerAdjustment(user.id);
  const add = direction === "add";
  const verb = add ? "补加" : "扣回";
  const unsureText = `没有收到结果，这次${verb}可能已经完成了。再点一次“${verb}”就知道结果，不会重复${verb}。`;
  const minor = typedMinor(typed);
  const ask = { direction, amount: typedAmount(typed) };
  // A 扣回 is held by 可用 before the cap: that is the bound it meets. Not
  // the one whose outcome is unknown, which goes again as it was (as in
  // WithdrawDialog; sweep 2026-11-21 E1).
  const bound =
    minor === null || minor <= 0 || once.unsure(ask)
      ? null
      : !add && minor > availableMinor
        ? `可用只有 ${fishText(Math.max(0, availableMinor))} 🐟，最多扣回这么多。`
        : minor > BALANCE_LIMITS.ownerAdjustMaxMinor
          ? `一次最多 ${fishText(BALANCE_LIMITS.ownerAdjustMaxMinor)} 🐟。`
          : null;
  const ready = minor !== null && minor > 0 && bound === null;
  const busy = adjust.isPending;
  const submit = async () => {
    if (!ready || busy) return;
    setError(null);
    try {
      await adjust.mutateAsync(once.input(ask, {}));
      once.settle();
      onClose();
    } catch (failure) {
      once.settle(failure);
      setError(writeFailureText(failure, unsureText));
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        setTyped(once.kept()?.amount ?? "");
        setError(null);
      }}
      busy={busy}
      title={add ? "补加🐟额" : "扣回🐟额"}
      text={
        add
          ? "不付款，只在账上给你记🐟。大家领了你的🐟额红包、再转出时，才从平台应用付出去，所以平台应用里要留够 LDC。"
          : "扣掉不用的🐟，网站管理里“替大家存着”的数跟着变少。发出未领的要等红包结束退回可用后才能扣。"
      }
      // Opened again on the one whose outcome is unknown: said again.
      error={error ?? (!busy && once.unsure(ask) ? unsureText : null)}
      actions={
        <>
          <Button onClick={onClose} aria-disabled={busy || undefined}>
            返回
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            aria-disabled={!ready || busy || undefined}
            data-disabled={!ready || undefined}
          >
            {busy ? "正在保存…" : add ? "补加" : "扣回"}
          </Button>
        </>
      }
    >
      <Field label={add ? "补加数量" : "扣回数量"} htmlFor={inputId}>
        <TextInput
          id={inputId}
          inputMode="decimal"
          suffix="🐟"
          value={typed}
          placeholder="0.00"
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (isPlainEnter(event)) void submit();
          }}
        />
      </Field>
      {/* Only once an amount is out of bounds, and which bound. */}
      <Reveal show={bound !== null}>
        <p className="text-xs text-danger">{bound}</p>
      </Reveal>
    </ConfirmDialog>
  );
}

const inviteStatusText = {
  pending: "待接受",
  accepted: "已接受",
  expired: "已过期",
  stopped: "已停用",
} as const;
const inviteStatusTone = {
  pending: "warning",
  accepted: "success",
  expired: "neutral",
  stopped: "neutral",
} as const;

/**
 * 邀请 (docs/balance-design.md §13): a LINUX DO username, then a link to
 * pass on, good for a day and one use. Below, the last few sent.
 */
function InviteDialog({
  open,
  onClose,
  user,
}: {
  open: boolean;
  onClose: () => void;
  user: SessionUser;
}) {
  const inputId = useId();
  const [username, setUsername] = useState("");
  const [made, setMade] = useState<{ url: string; username: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  // Looked up once typing pauses (0.3 s), not on every key.
  const settledName = useSettled(username);
  const preview = useInviteePreview(user.id, settledName);
  const mine = useMyInvites(user.id, open);
  const { create } = useInviteActions(user.id);
  const name = username.trim().replace(/^@/, "");
  const known = preview.data;
  const blocked = known?.self
    ? "不能邀请自己"
    : known?.member
      ? `@${known.user?.username ?? name} 已经开通`
      : null;
  const ready = name.length > 0 && blocked === null && !create.isPending;
  const reset = () => {
    setUsername("");
    setMade(null);
    setError(null);
  };
  const submit = async () => {
    if (!ready) return;
    setError(null);
    try {
      const result = await create.mutateAsync(name);
      // As it was typed (the link works whatever the case).
      setMade({ url: result.url, username: name });
    } catch (failure) {
      // A link lost on the way was never seen, so trying again is safe (07 §1;
      // sweep 2026-11-21 E5).
      setError(
        failureText(
          failure,
          "生成链接没有完成：网络或服务出了问题，还没拿到链接。可以再试一次。",
        ),
      );
    }
  };
  const invites = mine.data?.items ?? [];
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onClosed={reset}
      busy={create.isPending}
      title={
        <>
          邀请开通
          <PlusName />
        </>
      }
      text="输入对方的 LINUX DO 用户名，生成一条邀请链接发给对方。"
      error={error}
      actions={
        made ? (
          <>
            <Button onClick={onClose}>关闭</Button>
            <Button variant="primary" onClick={reset}>
              再邀请一个
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>返回</Button>
            <Button
              variant="primary"
              onClick={() => void submit()}
              aria-disabled={!ready || undefined}
              data-disabled={!ready || undefined}
            >
              {create.isPending ? "正在生成…" : "生成链接"}
            </Button>
          </>
        )
      }
    >
      <Swap id={made ? "made" : "form"}>
        {made ? (
          <div className="grid gap-2">
            <p className="text-sm text-ink-2">
              给 @{made.username} 的邀请链接：
            </p>
            <div className="flex items-center gap-2">
              <TextInput
                aria-label="邀请链接"
                readOnly
                value={made.url}
                mono
                className="min-w-0 flex-1"
                onFocus={(event) => event.currentTarget.select()}
              />
              <CopyButton value={made.url} label="邀请链接" />
            </div>
            <p className="text-xs text-ink-3">1 天内有效，只能用一次。</p>
          </div>
        ) : (
          <Field label="对方的用户名" htmlFor={inputId}>
            <TextInput
              id={inputId}
              value={username}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              prefix="@"
              placeholder="lafish"
              onChange={(event) => {
                // The @ is already there: a pasted “@name” keeps just one.
                setUsername(event.target.value.replace(/^\s*@+/, ""));
                setError(null);
              }}
              onKeyDown={(event) => {
                if (isPlainEnter(event)) void submit();
              }}
            />
            <Reveal show={name.length > 0 && known !== undefined}>
              {blocked ? (
                <p className="text-xs text-danger">{blocked}</p>
              ) : known?.user ? (
                <PersonLine person={known.user} />
              ) : (
                <p className="text-xs text-ink-3">
                  这个人还没来过本站，确认用户名没拼错就行。
                </p>
              )}
            </Reveal>
            <p className="text-xs text-ink-3">对方接受后开通🐟额 PLUS。</p>
          </Field>
        )}
      </Swap>
      {invites.length > 0 && (
        <section className="grid gap-1 border-line border-t pt-3">
          <h3 className="text-xs text-ink-3">最近的邀请</h3>
          <ul className="grid gap-1">
            {invites.map((invite) => (
              <li
                key={invite.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="min-w-0 truncate text-ink">
                  @{invite.acceptedBy?.username ?? invite.username}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-xs text-ink-3 tabular-nums">
                    {clockSeconds(invite.createdAt)}
                  </span>
                  <StatusChip tone={inviteStatusTone[invite.status]}>
                    {inviteStatusText[invite.status]}
                  </StatusChip>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </ConfirmDialog>
  );
}
