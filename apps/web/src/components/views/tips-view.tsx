import type {
  TipCard,
  TipList,
  TipMethod,
  TipMethods,
  TipRange,
} from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Check, ChevronDown, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useId, useState } from "react";
import { cn } from "../../lib/cn";
import { haptic } from "../../lib/haptics";
import { useHashTarget } from "../../lib/hash-target";
import { type SessionUser, useSessionUser } from "../../lib/session";
import { useMyTips, useTipCardActions, useTipList } from "../../lib/tips";
import { PlusTag } from "../balance/plus";
import { LazyListEnd, useQueryLazyList } from "../page/lazy-list";
import {
  Callout,
  EmptyNote,
  Facts,
  Page,
  PageHeader,
  PageSection,
  Panel,
} from "../page/page";
import {
  PageLoad,
  queriesLoad,
  queryLoad,
  ResultLoad,
  resultOf,
} from "../page/page-state";
import { useSearchChoice } from "../shell/use-search-choice";
import { WindowDialog } from "../shell/window-dialog";
import { failedText, linkText, OwnCards } from "../tips/own-cards";
import { TipRow, tipAmount } from "../tips/tip-row";
import { Button } from "../ui/button";
import { ButtonLink } from "../ui/button-link";
import { useArrivingRows } from "../ui/first-show";
import { RevealInline } from "../ui/reveal";
import { Segmented } from "../ui/segmented";
import { radius, Squircle } from "../ui/squircle";
import { StatusChip } from "../ui/status-chip";

// 我的打赏 (/tips, docs/tip-design.md §7): one's 打赏卡, then one list of
// tips, received or given, filtered by card, method and time.

/** 打赏记录's place on the page: a link to it (/tips#records) opens there. */
const RECORDS = "records";

export function TipsView() {
  const user = useSessionUser();
  if (!user) return null;
  return <MyTips key={user.id} user={user} />;
}

/**
 * Tips cannot come in at Credit 站: no LDC 商户 of one's own, or its key not
 * checked. The cards still take 🐟额 from 🐟额 PLUS; everyone else, guests
 * among them, cannot tip until it is set up. Creating cards is not held
 * back for it (the user, 2026-11-05): this says so wherever cards are made.
 */
export function ReceivingNotice({
  receiving,
}: {
  receiving: TipMethods["checkout"];
}) {
  const navigate = useNavigate();
  // `offline`: an environment that never reaches Credit 站 (Stage).
  if (receiving.available || receiving.reason === "offline") return null;
  return (
    <Callout
      tone="warning"
      title={
        receiving.reason === "unverified"
          ? "LDC 商户的凭证还没通过检查"
          : "还没有配置 LDC 商户"
      }
    >
      <p>
        现在只有开通🐟额 PLUS 的人能用🐟额打赏你，其他人和没登录的人都打赏不了。
        {receiving.reason === "unverified"
          ? "凭证检查通过后"
          : "配好商户、凭证检查通过后"}
        ，大家都能在 Credit 站打赏你，打赏的 LDC 进你的商户。
      </p>
      <ButtonLink
        href="/merchant"
        onGo={() => void navigate({ to: "/merchant" })}
        variant="secondary"
        size="xs"
        className="mt-2"
      >
        去配置商户
      </ButtonLink>
    </Callout>
  );
}

type Side = "in" | "out";
type MethodFilter = TipMethod | "all";

function MyTips({ user }: { user: SessionUser }) {
  const navigate = useNavigate();
  const query = useMyTips(user.id);
  useHashTarget("start");
  const actions = useTipCardActions(user.id);
  // In the address (07 §1): Back and a reload find the table as it was.
  const [side, setSide] = useSearchChoice<Side>("tab", "in", ["in", "out"]);
  const [range, setRange] = useSearchChoice<TipRange>("range", "week", [
    "today",
    "week",
    "all",
  ]);
  const [method, setMethod] = useSearchChoice<MethodFilter>("method", "all", [
    "all",
    "checkout",
    "balance",
  ]);
  // The 打赏卡 in the address is taken before the cards are in, so the
  // table loads with them; one that is not (or no longer) one's own, or
  // the only one, means all of them once they are.
  const router = useRouter();
  const [codes] = useState(() => {
    const raw = (router.state.location.search as Record<string, unknown>).card;
    return typeof raw === "string" && /^[2-9a-zA-Z]{6}$/.test(raw) ? [raw] : [];
  });
  const [cardCode, setCardCode] = useSearchChoice<string>("card", "", codes);
  const data = query.data;
  const card =
    side === "in" &&
    cardCode &&
    (!data ||
      (data.cards.length > 1 &&
        data.cards.some((item) => item.code === cardCode)))
      ? cardCode
      : "";
  const list = useTipList(user.id, side, {
    range,
    ...(card ? { card } : {}),
    ...(method !== "all" ? { method } : {}),
  });
  // The first rows come up in turn; another tab's slide in (11-motion §2, §3).
  const arriving = useArrivingRows(list.data !== undefined);
  const lazy = useQueryLazyList({
    hasNextPage: list.hasNextPage,
    isFetchingNextPage: list.isFetchingNextPage,
    isFetchNextPageError: list.isFetchNextPageError,
    fetchNextPage: list.fetchNextPage,
    pageCount: list.data?.pages.length ?? 0,
    isPlaceholderData: list.isPlaceholderData,
  });
  const pages = list.data?.pages ?? [];
  const tips = pages.flatMap((page) => page.tips);
  const stats = pages[0]?.stats ?? null;
  const canAdd = Boolean(data?.enabled && data.used < data.limit);
  const hide = actions.hideMessage;
  // Narrowed by 付法 or 打赏卡; the time is always one of three.
  const narrowed = method !== "all" || card !== "";
  const empty = {
    title: narrowed
      ? "没有符合条件的打赏"
      : side === "in"
        ? {
            today: "今天还没有收到打赏",
            week: "近 7 天没有收到打赏",
            all: "还没有收到过打赏",
          }[range]
        : {
            today: "今天还没有打赏过",
            week: "近 7 天没有打赏过",
            all: "还没有打赏过",
          }[range],
    text:
      narrowed || range !== "all"
        ? "换个筛选看看。"
        : side === "in"
          ? "把打赏卡贴到社区的帖子末尾或个人页的“关于我”里，看到的人点一下就能打赏你。"
          : "在社区的帖子里看到打赏卡，点一下就能打赏。",
  };
  return (
    // The cards, the tabs and the filters stay once shown; the table loads
    // in place.
    <PageLoad load={queriesLoad(query, list)} frame={queryLoad(query)}>
      {data && (
        <Page>
          <PageHeader
            title={
              <span className="inline-flex items-center gap-2">
                我的打赏
                <PlusTag
                  plus={data.plus}
                  onInvite={() => void navigate({ to: "/balance" })}
                />
              </span>
            }
            description="别人通过你的打赏卡给你的 LDC 和 🐟。"
            actions={
              <Button
                variant="primary"
                // Why is on the page: 打赏暂时关闭, or 已经用满.
                aria-disabled={!canAdd || undefined}
                data-disabled={!canAdd || undefined}
                onClick={() => {
                  if (canAdd) void navigate({ to: "/tips/new" });
                }}
              >
                新建打赏卡
              </Button>
            }
          />
          {!data.enabled && (
            <Callout tone="warning" title="打赏暂时关闭">
              所有打赏卡都显示“打赏暂停”，这期间不能打赏，也不能新建打赏卡。
            </Callout>
          )}
          <ReceivingNotice receiving={data.receiving} />
          <OwnCards user={user} data={data} />
          <PageSection title="打赏记录" id={RECORDS}>
            <div className="flex flex-col gap-3">
              <Segmented
                label="打赏记录分类"
                value={side}
                onChange={setSide}
                options={[
                  { value: "in", label: "收到的" },
                  { value: "out", label: "我打赏的" },
                ]}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Segmented
                  label="时间"
                  size="sm"
                  value={range}
                  onChange={setRange}
                  options={[
                    { value: "today", label: "今天" },
                    { value: "week", label: "近 7 天" },
                    { value: "all", label: "全部" },
                  ]}
                />
                <Segmented
                  label="付款方式"
                  size="sm"
                  value={method}
                  onChange={setMethod}
                  options={[
                    { value: "all", label: "全部付款方式" },
                    { value: "checkout", label: "Credit 站" },
                    { value: "balance", label: "🐟额" },
                  ]}
                />
                {/* Only 收到的 is by card, and only with two or more. */}
                <RevealInline show={side === "in" && data.cards.length > 1}>
                  <CardFilter
                    cards={data.cards}
                    value={card}
                    onChange={setCardCode}
                  />
                </RevealInline>
              </div>
            </div>
            <ResultLoad
              id={`${side}:${range}:${method}:${card}:${tips.length > 0 ? "rows" : "empty"}`}
              place={
                100 * ["in", "out"].indexOf(side) +
                10 * ["today", "week", "all"].indexOf(range) +
                ["all", "checkout", "balance"].indexOf(method)
              }
              load={resultOf(list)}
            >
              {tips.length === 0 ? (
                <EmptyNote title={empty.title} text={empty.text} />
              ) : (
                <div className="grid gap-3">
                  {side === "in" && stats && <Received stats={stats} />}
                  <div className="grid gap-2">
                    <Panel
                      as="ul"
                      className={cn("flex flex-col gap-0.5 p-1.5", arriving)}
                    >
                      <AnimatePresence initial={false}>
                        {tips.map((tip) => (
                          <TipRow
                            key={tip.id}
                            tip={tip}
                            onHide={
                              side === "in" && tip.message
                                ? () => {
                                    if (hide.isPending) return;
                                    hide.mutate({
                                      id: tip.id,
                                      hidden: !tip.messageHidden,
                                    });
                                  }
                                : undefined
                            }
                            busy={hide.isPending}
                            hiding={
                              hide.isPending && hide.variables?.id === tip.id
                            }
                            failure={
                              hide.isError && hide.variables?.id === tip.id
                                ? failedText(
                                    hide.variables.hidden
                                      ? "隐藏留言"
                                      : "显示留言",
                                    hide.error,
                                  )
                                : null
                            }
                          />
                        ))}
                      </AnimatePresence>
                    </Panel>
                    <LazyListEnd
                      list={lazy}
                      done={`共 ${formatCount(tips.length)} 条`}
                    />
                  </div>
                </div>
              )}
            </ResultLoad>
          </PageSection>
        </Page>
      )}
    </PageLoad>
  );
}

/**
 * What the filter took in. One sum, 1 🐟 as 1 LDC (tip-design §1, the
 * user), and how much of it is 🐟: that part is in 🐟额, not at Credit 站.
 * All of it 🐟 (only 🐟额 chosen, say), the sum is in 🐟: told by the
 * numbers, as the last filter's stay up while the next one's are read.
 */
function Received({ stats }: { stats: NonNullable<TipList["stats"]> }) {
  const fish =
    stats.balanceMinor > 0 && stats.balanceMinor === stats.amountMinor;
  return (
    <Panel className="px-5 py-4">
      <Facts
        // Two columns on a phone: the sum has the second line to itself, so
        // a long one keeps its unit.
        className="@wide/window:grid-cols-3 [&>:last-child]:col-span-2 @wide/window:[&>:last-child]:col-span-1"
        items={[
          { label: "次数", value: `${formatCount(stats.count)} 次` },
          {
            label: "打赏的人",
            value: `${formatCount(stats.people)} 人`,
            // Nobody knows who a guest is: 3 次 by guests alone is 0 人.
            note:
              stats.guests > 0
                ? `另有游客打赏 ${formatCount(stats.guests)} 次`
                : undefined,
          },
          {
            label: "合计",
            value: tipAmount(stats.amountMinor, fish ? "balance" : null),
            note:
              !fish && stats.balanceMinor > 0
                ? `其中 ${tipAmount(stats.balanceMinor, "balance")}`
                : undefined,
          },
        ]}
      />
    </Panel>
  );
}

/**
 * 收到的 by 打赏卡: a button saying which, opening the cards to choose
 * from. A bar of them would not fit (up to 30 with PLUS, names up to 20
 * characters), so they are a list in a dialog, as 三方积分's picker.
 */
function CardFilter({
  cards,
  value,
  onChange,
}: {
  cards: TipCard[];
  value: string;
  onChange: (code: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const chosen = cards.find((item) => item.code === value);
  const pick = (code: string) => {
    if (code !== value) haptic("selection");
    onChange(code);
    setOpen(false);
  };
  return (
    <>
      <Button
        size="sm"
        variant="quiet"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {chosen ? `打赏卡 · ${chosen.name}` : "全部打赏卡"}
        <ChevronDown aria-hidden="true" />
      </Button>
      <WindowDialog
        open={open}
        onClose={() => setOpen(false)}
        labelledBy={titleId}
        width="30rem"
      >
        <div className="flex max-h-[min(40rem,85cqh)] min-h-0 flex-col">
          <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              看哪张打赏卡收到的
            </h2>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="-mr-2 shrink-0"
              onClick={() => setOpen(false)}
            >
              <X />
            </Button>
          </header>
          <div className="view-scroll grid min-h-0 flex-1 content-start gap-2 overflow-y-auto overscroll-contain px-5 pb-5">
            <CardOption
              title="全部打赏卡"
              note="每张卡收到的都算"
              chosen={!chosen}
              onPick={() => pick("")}
            />
            {cards.map((item) => (
              <CardOption
                key={item.code}
                title={item.name}
                tag={
                  item.active
                    ? undefined
                    : item.stoppedByAdmin
                      ? "站长停用"
                      : "已停用"
                }
                note={[
                  linkText(item),
                  `近 7 天 ${formatCount(item.week.count)} 次`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                chosen={item.code === chosen?.code}
                onPick={() => pick(item.code)}
              />
            ))}
          </div>
        </div>
      </WindowDialog>
    </>
  );
}

function CardOption({
  title,
  tag,
  note,
  chosen,
  onPick,
}: {
  title: string;
  tag?: string;
  note: string;
  chosen: boolean;
  onPick: () => void;
}) {
  return (
    <Squircle radius={radius.choice}>
      <button
        type="button"
        aria-pressed={chosen}
        onClick={onPick}
        className="choice flex w-full items-center gap-3 px-3.5 py-3 text-left"
      >
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
            {title}
            {tag && <StatusChip tone="neutral">{tag}</StatusChip>}
          </span>
          <span className="text-xs text-ink-3">{note}</span>
        </span>
        {chosen && (
          <Check
            className="size-4 shrink-0 text-accent-ink"
            aria-hidden="true"
          />
        )}
      </button>
    </Squircle>
  );
}
