import type { DiscoveryCard, MiniHome } from "@hb/contracts";
import { formatCount } from "@hb/contracts";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { ExternalLink, History, RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { liftCard } from "../../web/src/components/hongbao/card-flight";
import {
  cardSeal,
  quantityLine,
} from "../../web/src/components/hongbao/hongbao-card";
import { JoinedRowButton } from "../../web/src/components/hongbao/joined-row";
import { Avatar } from "../../web/src/components/ui/avatar";
import { Button } from "../../web/src/components/ui/button";
import { EmojiText } from "../../web/src/components/ui/emoji-text";
import { HongbaoIcon } from "../../web/src/components/ui/hongbao-icon";
import { Reveal } from "../../web/src/components/ui/reveal";
import { radius, Squircle } from "../../web/src/components/ui/squircle";
import { cn } from "../../web/src/lib/cn";
import {
  joinedRecordOf,
  squareRecordOf,
} from "../../web/src/lib/record-shapes";
import { clockLabel, openingLabel } from "../../web/src/lib/roster-time";
import { amountText } from "../../web/src/lib/units";
import { readHome } from "./api";
import {
  Block,
  Nothing,
  RowSheen,
  rowsClass,
  Sheen,
  SiteMark,
  Surface,
} from "./block";
import { Board, HomeNotices, useExtras } from "./extras";
import { useHomeShape } from "./home-shape";
import { fullLink, OpenLink, useSiteLink } from "./open-link";
import type { MiniSdk } from "./sdk";
import { sendingAtom } from "./send-state";
import { MyTips, useTipsHome } from "./tips";

// The app's own page (docs/mini-app-design.md §12): on a wide frame a main
// column, what can be claimed now and what one claimed, and beside it a
// narrow one, 发红包, 我的打赏 and 小程序通知; else one column, 发红包 first.
// Each list is a short one, its whole on 红包站; a 红包 in it opens here.
//
// Only what is above can move what is below as it comes in: 发红包 is first
// and there from the first frame, 小程序通知 (there or not) is last, and 公告
// comes with the lists under it.
//
// It stays while a page opened from it is over it (stage.tsx): its parts come
// up in turn once, and Back finds it as it was left.

/** The lists wait this long for a 公告 to come with them, no longer. */
const BOARD_WAIT_MS = 1_500;

/** One component for either, so the button's words stay where they are. */
const SendIcon = ({ here }: { here: boolean }) =>
  here ? (
    <HongbaoIcon aria-hidden="true" />
  ) : (
    <ExternalLink aria-hidden="true" />
  );

/** 发红包, here or, while that is not open to them, on 红包站's own page. */
function Send({
  sdk,
  here,
  onSend,
}: {
  sdk: MiniSdk;
  here: boolean;
  onSend: () => void;
}) {
  const site = useSiteLink(sdk, "/new");
  return (
    <Surface className="grid items-center gap-2.5 @wide/window:grid-cols-[1fr_16rem] @wide/window:gap-4 @roomy/window:grid-cols-1 @roomy/window:gap-2.5">
      <Button
        variant="primary"
        size="lg"
        className="w-full @wide/window:order-last @roomy/window:order-none"
        aria-disabled={site.opening || undefined}
        onClick={here ? onSend : site.open}
      >
        <SendIcon here={here} />
        发红包
      </Button>
      <div className="text-center text-xs text-ink-2 @wide/window:text-left @wide/window:text-sm @roomy/window:text-center @roomy/window:text-xs">
        <p>
          {site.failed
            ? "没能打开，请手动复制链接。"
            : here
              ? "发出后会给你一段代码，贴进帖子大家就能领。"
              : "会打开红包站，在那里发。"}
        </p>
        {site.failed && (
          <p className="break-all select-all">{fullLink("/new")}</p>
        )}
      </div>
      <Sent sdk={sdk} />
    </Surface>
  );
}

/** 红包记录 → 我发的, on 红包站: what one sent is kept and managed there. */
const SENT = "/history?tab=sent";

function Sent({ sdk }: { sdk: MiniSdk }) {
  const { failed, opening, open } = useSiteLink(sdk, SENT);
  return (
    <div className="-mx-2 -mb-2 grid border-t border-line pt-2 @wide/window:col-span-full @wide/window:order-last">
      <button
        type="button"
        title="在红包站打开"
        aria-disabled={opening || undefined}
        onClick={open}
        className={cn(
          "press flex min-h-14 w-full items-center gap-3 rounded-[14px] px-2 py-1.5 text-left hover:bg-fill",
          opening && "loading-sheen",
        )}
      >
        <Squircle radius={10}>
          <span className="grid size-8 shrink-0 place-items-center bg-gold-soft text-gold-ink">
            <History aria-hidden="true" className="size-[18px]" />
          </span>
        </Squircle>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-sm font-semibold text-ink">我发的红包</span>
          <span className="text-xs text-ink-2">
            领取记录和管理都在红包站
          </span>
        </span>
        <ExternalLink
          aria-hidden="true"
          className="size-4 shrink-0 text-ink-3"
        />
      </button>
      {failed && (
        <div role="alert" className="px-2 pb-2 text-xs text-ink-2">
          <p>没能打开，请手动复制链接。</p>
          <p className="break-all select-all">{fullLink(SENT)}</p>
        </div>
      )}
    </div>
  );
}

/**
 * One of 红包广场, all of it red: who sent it, its title, the reward and
 * what is left, and its seal to press. As 红包站's card says it
 * (hongbao-card.tsx), in half the height.
 */
function SquareStrip({
  card,
  own,
  onOpen,
}: {
  card: DiscoveryCard;
  own: boolean;
  onOpen: () => void;
}) {
  const record = squareRecordOf(card, null);
  const { activity, view, mine } = record;
  const { glyph } = cardSeal(activity, view);
  // 即将开放 (scheduled-opening §7): a draft timed to open.
  const opening = activity.draft ? activity.scheduledOpenAt : undefined;
  const tags = [
    activity.participation === "password" && activity.mode !== "code"
      ? "口令红包"
      : null,
    own ? "你发的" : mine?.text,
  ].filter((tag) => tag != null);
  const left =
    view.quantity.kind === "pool"
      ? `还剩 ${amountText(view.quantity.left, activity.unit)}`
      : quantityLine(activity, view);
  return (
    // What of it goes on to its page is named (card-flight.ts).
    <div data-fly-card={activity.id}>
      <Squircle radius={radius.card}>
        <button
          type="button"
          onClick={(event) => {
            liftCard(event.currentTarget.closest("[data-fly-card]"), record);
            onOpen();
          }}
          className={cn(
            "hb-card-cover hb-strip press lift flex h-29 w-full items-center gap-3 px-4 text-left",
            activity.mode === "code" && "hb-code",
          )}
        >
          <span className="grid min-w-0 flex-1 text-xs text-cream-2">
            <span className="flex h-5 min-w-0 items-center gap-1.5">
              <span className="inline-flex shrink-0" data-fly="avatar">
                <Avatar
                  name={activity.author.displayName}
                  src={activity.author.avatarUrl}
                  size={18}
                />
              </span>
              <span className="truncate" data-fly="name">
                {activity.author.displayName}
              </span>
              {tags.map((tag) => (
                <Squircle key={tag} radius={6}>
                  <span className="hb-chip-red shrink-0 px-1.5 leading-5">
                    {tag}
                  </span>
                </Squircle>
              ))}
            </span>
            <span
              className="hb-cover-title mt-0.5 mb-1 truncate text-lg leading-7 font-semibold text-cream"
              data-fly="title"
            >
              <EmojiText text={activity.title} />
            </span>
            <span className="truncate">{activity.rewardSummary}</span>
            <span className="truncate">
              {opening !== undefined
                ? `${openingLabel(opening)} 开放`
                : `${left} · ${activity.mode === "timed_draw" ? "开奖" : "截止"} ${clockLabel(view.deadlineAt)}`}
            </span>
          </span>
          <span
            aria-hidden="true"
            className={cn(
              "hb-card-seal relative grid size-11 shrink-0 place-items-center rounded-full font-bold",
              Array.from(glyph).length > 1 ? "text-[11px]" : "text-base",
              // Not yet to be pressed.
              opening !== undefined && "hb-seal-muted",
            )}
          >
            {glyph}
          </span>
        </button>
      </Squircle>
    </div>
  );
}

/** 0, 1, … for `count` rows of sheen. */
const rows = (count: number) => Array.from({ length: count }, (_, row) => row);

/** What can be claimed now, or soon: a few, 进行中 first. */
function Square({
  sdk,
  cards,
  expected,
  name,
  onOpen,
}: {
  sdk: MiniSdk;
  /** Undefined while they are read, `expected` of them most likely. */
  cards: MiniHome["square"] | undefined;
  expected: number;
  /** The viewer's 社区 name. */
  name: string | undefined;
  onOpen: (id: string) => void;
}) {
  const grid = "grid gap-2.5 @wide/window:grid-cols-2";
  const none = <Nothing>现在没有正在进行的红包。</Nothing>;
  return (
    <Block
      title="红包广场"
      aside={<OpenLink sdk={sdk} to="/square" label="查看全部" aside />}
    >
      {cards?.length ? (
        <div className={cn(grid, "arrive-rows")}>
          {cards.map((card) => (
            <SquareStrip
              key={card.id}
              card={card}
              own={card.author.username === name}
              onOpen={() => onOpen(card.id)}
            />
          ))}
        </div>
      ) : cards ? (
        none
      ) : expected ? (
        <div className={grid}>
          {rows(expected).map((row) => (
            <div
              key={row}
              className="loading-sheen h-29 rounded-[20px] bg-fill"
            />
          ))}
        </div>
      ) : (
        <Sheen>{none}</Sheen>
      )}
    </Block>
  );
}

/** The last few 红包 one claimed or signed up for. */
function Joined({
  sdk,
  joined,
  expected,
  onOpen,
}: {
  sdk: MiniSdk;
  /** Undefined while they are read, `expected` of them most likely. */
  joined: MiniHome["joined"] | undefined;
  expected: number;
  onOpen: (id: string) => void;
}) {
  const none = <Nothing>还没有领过红包。</Nothing>;
  return (
    <Block
      title="我领到的"
      aside={
        joined && joined.total > joined.items.length ? (
          <OpenLink
            sdk={sdk}
            to="/history?tab=joined"
            label={`查看全部 ${formatCount(joined.total)} 个`}
            aside
          />
        ) : null
      }
    >
      {joined?.items.length ? (
        <div className={cn(rowsClass, "arrive-rows")}>
          {joined.items.map(joinedRecordOf).map((item) => (
            <div key={item.key}>
              <JoinedRowButton
                item={item}
                dense
                onOpen={(row) => {
                  liftCard(row ?? null, item.activityId);
                  onOpen(item.activityId);
                }}
              />
            </div>
          ))}
        </div>
      ) : joined ? (
        none
      ) : expected ? (
        <div className={rowsClass}>
          {rows(expected).map((row) => (
            <RowSheen key={row} envelope />
          ))}
        </div>
      ) : (
        <Sheen>{none}</Sheen>
      )}
    </Block>
  );
}

export function Home({
  sdk,
  guest,
  onOpen,
  onTip,
  onSend,
  onTest,
}: {
  sdk: MiniSdk;
  /** In place of it all for someone not signed in to the 社区. */
  guest: ReactNode;
  onOpen: (id: string) => void;
  /** One of their 打赏卡, by its code. */
  onTip: (code: string) => void;
  onSend: () => void;
  onTest: () => void;
}) {
  const source = useExtras(sdk, "home", null, "", true);
  const home = useQuery({
    queryKey: ["mini-home"],
    queryFn: () => readHome(sdk),
    // Back from a 红包 a moment later: as it was (app.tsx reads it again).
    staleTime: 15_000,
  });
  const tips = useTipsHome(sdk);
  const shape = useHomeShape(
    sdk,
    home.data && tips.data && source.settled
      ? {
          square: home.data.square.length,
          joined: home.data.joined.items.length,
          tips: tips.data.cards.length,
          board: source.extras?.board ?? [],
        }
      : null,
  );
  /** Their 社区 name; null: not signed in to it. */
  const [name, setName] = useState<string | null | undefined>();
  useEffect(() => {
    sdk.user.getCurrent().then(
      (user) => setName(user?.username ?? null),
      () => setName(null),
    );
  }, [sdk]);
  // One sent from here and not known yet to be out: asked about there only.
  const sending = useAtomValue(sendingAtom);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setWaited(true), BOARD_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  if (name === null) return <>{guest}</>;
  const { extras } = source;
  const lists = source.settled || waited ? home.data : undefined;
  // As it was last time until the lists are in, and then as it is now.
  const board = (lists && extras ? extras : shape).board;
  return (
    <div className="arrive mx-auto grid max-w-[42rem] gap-3 px-3 pt-3 pb-6 @wide/window:gap-4 @wide/window:px-4 @wide/window:pt-5 @roomy/window:max-w-[67rem] @roomy/window:grid-cols-[minmax(0,1fr)_20.5rem] @roomy/window:grid-rows-[auto_1fr] @roomy/window:px-6 @roomy/window:pt-6">
      <div className="@roomy/window:col-start-2">
        <Send
          sdk={sdk}
          here={extras?.send !== false || sending !== null}
          onSend={onSend}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-3 @wide/window:gap-4 @roomy/window:col-start-1 @roomy/window:row-span-2 @roomy/window:row-start-1">
        <Reveal show={board.length > 0}>
          <div className="grid gap-3">
            <Board sdk={sdk} items={board} />
          </div>
        </Reveal>
        {home.isError && !home.data ? (
          <Surface className="grid min-h-27 content-center justify-items-center gap-3 text-sm text-ink-2">
            <p role="alert">{home.error.message}</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void home.refetch()}
            >
              <RotateCcw aria-hidden="true" />
              再试一次
            </Button>
          </Surface>
        ) : (
          <>
            <Square
              sdk={sdk}
              cards={lists?.square}
              expected={shape.square}
              name={name}
              onOpen={onOpen}
            />
            <Joined
              sdk={sdk}
              joined={lists?.joined}
              expected={shape.joined}
              onOpen={onOpen}
            />
          </>
        )}
      </div>
      <div className="grid content-start gap-3 @wide/window:gap-4 @roomy/window:col-start-2">
        <MyTips sdk={sdk} tips={tips} expected={shape.tips} onOpen={onTip} />
        <HomeNotices sdk={sdk} source={source} />
      </div>
      <footer className="grid justify-items-center gap-1 pt-4 @roomy/window:col-span-2">
        <SiteMark />
        {extras?.tester && (
          <Button
            variant="ghost"
            size="xs"
            className="text-xs font-normal text-ink-3"
            onClick={onTest}
          >
            通知测试页（只有站长能看到）
          </Button>
        )}
      </footer>
    </div>
  );
}
