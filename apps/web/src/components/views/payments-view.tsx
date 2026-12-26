import {
  ACCOUNT_PAYMENT_SEARCH_MAX,
  type AccountPayment,
  type AccountPaymentFilter,
  type AccountPaymentGroup,
  type AccountPaymentSummary,
  type Merchant,
} from "@hb/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { AlertTriangle, KeyRound, Plus } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useActivityFacts } from "../../lib/activity-facts";
import { activityPath } from "../../lib/activity-route";
import { useMerchants } from "../../lib/merchants";
import {
  convertedPayment,
  failedPaymentNote,
  heldPaymentReason,
  merchantPausedFor,
  payoutLabel,
  quotaResumeWords,
  shortPaymentReason,
} from "../../lib/payment-display";
import { useAccountPaymentPages } from "../../lib/payments";
import { sentRecordOf } from "../../lib/records";
import { clockLabel } from "../../lib/roster-time";
import { type SessionUser, useSessionUser } from "../../lib/session";
import { useOmniboxController } from "../omnibox/use-omnibox-controller";
import {
  type LazyList,
  LazyListEnd,
  useQueryLazyList,
} from "../page/lazy-list";
import { MoneyRow } from "../page/money-row";
import {
  Callout,
  EmptyNote,
  Facts,
  Page,
  PageHeader,
  Panel,
} from "../page/page";
import { PageLoad, queryLoad, ResultLoad, resultOf } from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { MoreLink } from "../ui/button-link";
import { Segmented } from "../ui/field";
import { MiniEnvelope } from "../ui/mini-envelope";
import { MorphLabel } from "../ui/morph-label";
import { Reveal, RevealInline } from "../ui/reveal";
import { ShareBar } from "../ui/share-bar";
import { SearchBox, useSettled } from "./admin/admin-frame";
import { MerchantPauseNote } from "./merchant-pause";

/** From here a person or a number is looked for, not scrolled to: one batch. */
const SEARCH_FROM = 20;

function PaymentRow({
  payment,
  draw,
}: {
  payment: AccountPayment;
  draw: boolean;
}) {
  const navigate = useNavigate();
  const recipient = payment.recipientProfile;
  const at = Date.parse(payment.createdAt);
  // Its face and name are the claimant's: the money went to the 站长 for
  // their 🐟额 (docs/claim-convert-design.md §8.4).
  const full = [
    convertedPayment(payment) ? `转入 @${recipient.username} 的🐟额` : null,
    payment.status === "failed"
      ? failedPaymentNote(payment)
      : payment.status !== "confirmed" && payment.reason
        ? heldPaymentReason(payment)
        : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const short = shortPaymentReason(payment);
  return (
    <MoneyRow
      lead={
        <Avatar
          name={recipient.displayName}
          src={recipient.avatarUrl}
          size={36}
        />
      }
      // Of three momo, the @用户名 tells which: with no room beside the
      // name it goes under it, whole.
      title={
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="max-w-full truncate">{recipient.displayName}</span>
          <span className="max-w-full truncate text-xs text-ink-3">
            @{recipient.username}
          </span>
        </span>
      }
      // A phone has room for the reason in a few words, whole; the sentence
      // is on wide windows, and in the payment's own page. Only the one on
      // screen is read out.
      line={
        (full || short) && (
          <>
            {short && <span className="@wide/window:hidden">{short}</span>}
            {full && <span className="hidden @wide/window:inline">{full}</span>}
          </>
        )
      }
      at={at}
      when={
        <>
          {clockLabel(at)}
          {/* No room for it on a narrow phone, beside a day long past. */}
          <span className="hidden @wide/window:inline">
            {draw ? " 中奖" : " 领取"}
          </span>
        </>
      }
      amount={`${payment.amount} LDC`}
      amountTone={payment.status === "failed" ? "quiet" : "ink"}
      status={payoutLabel(payment)}
      href={`/payments/${payment.id}`}
      onGo={() =>
        void navigate({
          to: "/payments/$paymentId",
          params: { paymentId: payment.id },
        })
      }
    />
  );
}

/** How far a 红包's payments are: all of them, whatever the filter. */
function GroupProgress({ group }: { group: AccountPaymentGroup }) {
  const { confirmedCount, openCount, failedCount } = group;
  const all = confirmedCount + openCount + failedCount;
  if (confirmedCount === all)
    return <p className="text-xs text-ink-3">{all} 笔，全部已发放</p>;
  return (
    <>
      {/* Each part whole: on a phone the last ones go to a second line. */}
      <p className="flex flex-wrap gap-x-2.5 text-xs text-ink-3 tabular-nums">
        <span>
          已发放 {confirmedCount} / {all} 笔
        </span>
        {openCount > 0 && (
          <span className="text-warning">{openCount} 笔未完成</span>
        )}
        {failedCount > 0 && <span>{failedCount} 笔发放失败</span>}
      </p>
      {openCount > 0 && (
        <div className="pt-1">
          <ShareBar part={confirmedCount / all} />
        </div>
      )}
    </>
  );
}

function GroupHead({
  group,
  user,
}: {
  group: AccountPaymentGroup;
  user: SessionUser;
}) {
  const { leaveTo } = useOmniboxController();
  const { view } = sentRecordOf(group, {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  });
  return (
    <div className="flex items-center gap-3 px-1">
      <MiniEnvelope ended={view.ended && view.endReason !== "settling"} />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <h2 className="truncate text-base font-semibold text-ink">
          {group.title}
        </h2>
        <GroupProgress group={group} />
      </div>
      <MoreLink
        href={activityPath(group.id)}
        onGo={() => void leaveTo({ to: "activity", id: group.id })}
      >
        打开红包
      </MoreLink>
    </div>
  );
}

type Section = { activityId: string; payments: AccountPayment[] };

function SectionPanel({
  section,
  group,
}: {
  section: Section;
  group: AccountPaymentGroup | undefined;
}) {
  const draw = group?.reward?.mode === "timed_draw";
  return (
    <Panel className="p-1.5">
      <ul className="flex flex-col gap-0.5">
        <AnimatePresence initial={false}>
          {section.payments.map((payment) => (
            <PaymentRow key={payment.id} payment={payment} draw={draw} />
          ))}
        </AnimatePresence>
      </ul>
    </Panel>
  );
}

/**
 * The payments as one stream that loads 20 more as its end comes near. On
 * /payments it is grouped by 红包, and a group a batch cuts in two goes on
 * in the next one under the same head; on 🧾 it is the one 红包's.
 */
function PaymentStream({
  payments,
  groups,
  grouped,
  user,
  list,
  done,
}: {
  payments: AccountPayment[];
  groups: Record<string, AccountPaymentGroup>;
  grouped: boolean;
  user: SessionUser;
  list: LazyList;
  done: string;
}) {
  const sections: Section[] = [];
  for (const payment of payments) {
    const last = sections.at(-1);
    if (last?.activityId === payment.activityId) last.payments.push(payment);
    else sections.push({ activityId: payment.activityId, payments: [payment] });
  }
  return (
    <div
      // Never wider than the page: a row's longest word would push it.
      className="grid grid-cols-[minmax(0,1fr)] gap-6 @wide/window:gap-8"
      aria-busy={list.state === "loading" || undefined}
    >
      {sections.map((section) => {
        const group = groups[section.activityId];
        // A group cut by a batch goes on under its own head: its first
        // payment tells the two apart.
        const key = `${section.activityId}:${section.payments[0]?.id}`;
        return grouped && group ? (
          <section key={key} className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
            <GroupHead group={group} user={user} />
            <SectionPanel section={section} group={group} />
          </section>
        ) : (
          <SectionPanel key={key} section={section} group={group} />
        );
      })}
      <LazyListEnd
        list={list}
        done={done}
        className="-mt-3 @wide/window:-mt-5"
      />
    </div>
  );
}

/**
 * 未完成's note: what comes next for those payments. 发放异常 have stopped,
 * so they are not among the ones it speaks of. Of several merchants,
 * stopped for different things (or one of them not), it only counts: each
 * has its own note under the figures. So it does while not each of them is
 * read (null). Those only waiting for their claimant, or for 转入🐟额, wait
 * for no merchant.
 */
function openNote(summary: AccountPaymentSummary, paying: Merchant[] | null) {
  const { openCount, attentionCount, heldCount } = summary;
  if (openCount === 0) return "没有等待发放的";
  const rest = openCount - attentionCount;
  if (rest <= 0) return `${openCount} 笔，都是发放异常`;
  const sendable = rest > heldCount;
  if (sendable && !paying) return `${openCount} 笔`;
  const [first] = (sendable && paying) || [];
  const pausedFor = first ? merchantPausedFor(first) : null;
  if (
    sendable &&
    paying?.some((merchant) => merchantPausedFor(merchant) !== pausedFor)
  )
    return `${openCount} 笔`;
  const next =
    pausedFor === "funds"
      ? "等商户补足余额"
      : pausedFor === "credentials"
        ? "等你更新密钥"
        : pausedFor === "quota"
          ? `今日额度已用完，${quotaResumeWords(first?.quotaResumeAt)}继续`
          : "系统会继续处理";
  return attentionCount > 0
    ? `${openCount} 笔，其中 ${rest} 笔${next}`
    : `${openCount} 笔，${next}`;
}

/**
 * The merchants whose payments are still to go out. Read once, and again
 * with the payments' own poll, a minute apart at most (no poll of its own):
 * when that shows they moved (a payment paid, a reason come or gone), and
 * while what was read is still to change (until when a balance is waited
 * for is known a minute after the wait began; a 密钥 being checked) or was
 * not read at all.
 */
function usePayingMerchants(
  userId: string,
  summary: AccountPaymentSummary | undefined,
  payments: AccountPayment[],
  readAt: number,
) {
  const open = summary?.openCount ?? 0;
  const ids = summary?.openMerchantIds ?? [];
  const query = useMerchants(userId, null, { enabled: open > 0, poll: false });
  const { data, dataUpdatedAt, errorUpdatedAt, refetch } = query;
  const moved = [
    summary?.confirmedCount,
    open,
    ...new Set(
      payments.flatMap((payment) =>
        payment.status === "waiting" ? [payment.reason] : [],
      ),
    ),
  ].join(":");
  const unsettled = data?.items.some(
    (merchant) =>
      ids.includes(merchant.id) &&
      ((merchant.pausedReason === "funds" && !merchant.fundsStopAt) ||
        merchant.credentialVerification.status === "checking"),
  );
  const seen = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: readAt is each read of the payments: a change too soon after the last read is taken up by a later one
  useEffect(() => {
    const read = Math.max(dataUpdatedAt, errorUpdatedAt);
    // Off, or on its way for the first time.
    if (open === 0 || read === 0) return;
    if (data && seen.current === null) seen.current = moved;
    if (data && seen.current === moved && !unsettled) return;
    if (Date.now() - read < 60_000) return;
    if (data) seen.current = moved;
    void refetch();
  }, [
    data,
    dataUpdatedAt,
    errorUpdatedAt,
    moved,
    open,
    readAt,
    refetch,
    unsettled,
  ]);
  const rank = { funds: 0, credentials: 1, quota: 2 } as const;
  const order = (merchant: Merchant) => {
    const pausedFor = merchantPausedFor(merchant);
    return pausedFor ? rank[pausedFor] : 3;
  };
  const all = [...(data?.items ?? [])].sort((a, b) => order(a) - order(b));
  const paying = all.filter((merchant) => ids.includes(merchant.id));
  return {
    all,
    paying,
    /** Each of them read: else what they wait for is not known. */
    known: paying.length === ids.length,
    /** With 刷新: they are part of what the page says. */
    reread: () => (open > 0 ? refetch() : null),
  };
}

/**
 * The search, kept in the address as the filters are (useSearchChoice): a
 * replace on the same entry, so Back finds it and adds no step. Read from
 * the address's own text: the router makes a number of a 业务号's digits.
 */
function useAddressSearch() {
  const router = useRouter();
  const [typed, setTyped] = useState(() =>
    (new URLSearchParams(router.state.location.searchStr).get("q") ?? "").slice(
      0,
      ACCOUNT_PAYMENT_SEARCH_MAX,
    ),
  );
  const came = useRef(typed !== "");
  const page = useRef(router.state.location.pathname);
  const q = useSettled(typed.trim());
  useEffect(() => {
    // Not on the address of the page that comes after this one.
    if (router.state.location.pathname !== page.current) return;
    const url = new URL(window.location.href);
    if ((url.searchParams.get("q") ?? "") === q) return;
    if (q) url.searchParams.set("q", q);
    else url.searchParams.delete("q");
    router.history.replace(
      `${url.pathname}${url.search}`,
      router.history.location.state,
    );
  }, [q, router]);
  return { typed, setTyped, q, came: came.current };
}

/**
 * 付款记录: what the account's 红包 paid out, through its merchants. One
 * place for what production split between the merchant's payment dialog and
 * the /my/payments workbench. `activityId` narrows it to one 红包 (🧾).
 */
export function PaymentsView({ activityId }: { activityId?: string }) {
  const user = useSessionUser();
  if (!user) return null;
  // Keyed: another account never sees this one's figures while it loads.
  return <Payments key={user.id} user={user} activityId={activityId} />;
}

function Payments({
  user,
  activityId,
}: {
  user: SessionUser;
  activityId?: string;
}) {
  const { leaveTo } = useOmniboxController();
  const navigate = useNavigate();
  const [filter, setFilter] = useSearchChoice<AccountPaymentFilter>(
    "filter",
    "all",
    ["all", "open", "attention", "confirmed", "failed"],
  );
  const search = useAddressSearch();
  const { q } = search;
  const query = useAccountPaymentPages(user.id, filter, activityId, q);
  const list = useQueryLazyList({
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
    fetchNextPage: query.fetchNextPage,
    pageCount: query.data?.pages.length ?? 0,
    isPlaceholderData: query.isPlaceholderData,
  });
  const pages = query.data?.pages ?? [];
  const first = pages[0];
  // The figures over the list are the account's (every filter's first page
  // carries them): they stay while another filter's list loads.
  const fresh = first?.summary;
  const kept = useRef(fresh);
  if (fresh) kept.current = fresh;
  const summary = fresh ?? kept.current;
  const payments = pages.flatMap((page) => page.items);
  const merchants = usePayingMerchants(
    user.id,
    summary,
    payments,
    query.dataUpdatedAt,
  );
  const load = {
    ...queryLoad(query),
    refetch: async () => {
      const [read] = await Promise.all([query.refetch(), merchants.reread()]);
      return !read.isError;
    },
  };
  // 查看 leaves with the filter it chooses: focus goes on to that filter.
  const filters = useRef<HTMLDivElement>(null);
  const [jumped, setJumped] = useState(false);
  useEffect(() => {
    if (!jumped) return;
    setJumped(false);
    filters.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.focus();
  }, [jumped]);
  const groups = Object.assign(
    {},
    ...pages.map((page) => page.activities),
  ) as Record<string, AccountPaymentGroup>;
  const all = summary
    ? summary.confirmedCount + summary.openCount + summary.failedCount
    : 0;
  // 🧾: the 红包's title over the page (its public read is in the cache).
  const single = useActivityFacts(activityId ?? null);

  return (
    <PageLoad load={load} frame={{ ...load, hasData: summary !== undefined }}>
      {summary && (
        <Page>
          <PageHeader
            refreshable
            back={
              single && activityId
                ? { label: single.title, href: activityPath(activityId) }
                : undefined
            }
            title="付款记录"
            description={
              activityId
                ? "这个红包付给领取者的 LDC，由你的集市应用直接发出。"
                : "集市应用付给领取者的每一笔，本站都会核对，不会重复付款。"
            }
          />
          {all === 0 ? (
            <EmptyNote
              title={single?.fish ? "这个红包从🐟额发" : "还没有付款"}
              text={
                single?.fish
                  ? "没有付款记录，领到的直接记进🐟额。"
                  : activityId
                    ? "有人领取后，这里会出现付给领取者的那一笔。"
                    : "你的红包有人领取后，这里会出现付给领取者的每一笔。"
              }
              action={
                activityId ? undefined : (
                  <Button
                    variant="primary"
                    onClick={() => void leaveTo({ to: "/new" })}
                  >
                    <Plus />
                    发红包
                  </Button>
                )
              }
            />
          ) : (
            <>
              <Panel className="p-5">
                <Facts
                  className="@wide/window:grid-cols-2"
                  items={[
                    {
                      label: "已发放",
                      value: `${summary.confirmedAmount} LDC`,
                      note: `${summary.confirmedCount} 笔`,
                    },
                    {
                      label: "未完成",
                      value: `${summary.openAmount} LDC`,
                      // Its words follow the merchants, read after it.
                      note: (
                        <MorphLabel fit={false}>
                          {openNote(
                            summary,
                            merchants.known ? merchants.paying : null,
                          )}
                        </MorphLabel>
                      ),
                    },
                  ]}
                />
              </Panel>
              {/* These follow the polls: they open and close in place. */}
              {merchants.all.map((merchant) => (
                <MerchantPauseNote
                  key={merchant.id}
                  merchant={merchant}
                  paying={merchants.paying.includes(merchant)}
                  named={merchants.all.length > 1}
                />
              ))}
              <Reveal
                show={
                  summary.repairableCount > 0 &&
                  Boolean(summary.firstRepairableId)
                }
              >
                <Callout
                  tone="warning"
                  icon={KeyRound}
                  title={`有 ${summary.repairableCount} 笔付款等你更新原来集市应用的密钥`}
                >
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>商户换过 Client ID，原应用的密钥失效了。</span>
                    <MoreLink
                      className="-my-1 -ml-2.5"
                      href={`/payments/${summary.firstRepairableId}`}
                      onGo={() =>
                        void navigate({
                          to: "/payments/$paymentId",
                          params: {
                            paymentId: summary.firstRepairableId ?? "",
                          },
                        })
                      }
                    >
                      去更新
                    </MoreLink>
                  </span>
                </Callout>
              </Reveal>
              <Reveal show={summary.attentionCount > 0}>
                <Callout
                  tone="danger"
                  icon={AlertTriangle}
                  title={`有 ${summary.attentionCount} 笔付款发放异常`}
                >
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>这几笔已经停住，点开可以看到原因。</span>
                    <RevealInline show={filter !== "attention"}>
                      <MoreLink
                        className="-my-1 -ml-2.5"
                        href="?filter=attention"
                        onGo={() => {
                          // All of them, not those of a search.
                          search.setTyped("");
                          setFilter("attention");
                          setJumped(true);
                        }}
                      >
                        查看
                      </MoreLink>
                    </RevealInline>
                  </span>
                </Callout>
              </Reveal>
              <div className="flex flex-col gap-3">
                <Reveal show={all >= SEARCH_FROM || search.came}>
                  <SearchBox
                    label="找一笔付款"
                    value={search.typed}
                    onChange={search.setTyped}
                    maxLength={ACCOUNT_PAYMENT_SEARCH_MAX}
                    placeholder="找一笔：用户名、昵称或业务号"
                  />
                </Reveal>
                <div ref={filters}>
                  <Segmented
                    label="付款状态"
                    value={filter}
                    onChange={setFilter}
                    options={[
                      { value: "all", label: "全部", count: all },
                      {
                        value: "open",
                        label: "未完成",
                        count: summary.openCount,
                      },
                      // As 发放失败 below: only when there is some.
                      ...(summary.attentionCount > 0 || filter === "attention"
                        ? [
                            {
                              value: "attention" as const,
                              label: "发放异常",
                              count: summary.attentionCount,
                            },
                          ]
                        : []),
                      {
                        value: "confirmed",
                        label: "已发放",
                        count: summary.confirmedCount,
                      },
                      // 发放失败 is over: shown only when there is some (07 §8).
                      ...(summary.failedCount > 0 || filter === "failed"
                        ? [
                            {
                              value: "failed" as const,
                              label: "发放失败",
                              count: summary.failedCount,
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
              </div>
              <ResultLoad
                id={`${filter}:${q}:${payments.length === 0 ? "empty" : "rows"}`}
                load={resultOf(query)}
                className="grid-cols-[minmax(0,1fr)]"
              >
                {payments.length === 0 ? (
                  <EmptyNote
                    title={q ? "没有找到" : "没有符合条件的付款"}
                    text={
                      !q
                        ? "换个筛选看看。"
                        : filter === "all"
                          ? "换个用户名、昵称或业务号试试。"
                          : "换个筛选，或者改一下搜索的内容。"
                    }
                  />
                ) : (
                  <PaymentStream
                    payments={payments}
                    groups={groups}
                    grouped={!activityId}
                    user={user}
                    // A search always says how many it found.
                    list={q ? { ...list, paged: true } : list}
                    done={`共 ${first?.total ?? payments.length} 笔`}
                  />
                )}
              </ResultLoad>
            </>
          )}
        </Page>
      )}
    </PageLoad>
  );
}
